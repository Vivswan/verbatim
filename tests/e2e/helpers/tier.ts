// The release tier's environment, read once for every file of the tier: the five variables of a run, each with its
// default, the pins, and the fence the tier's runs open. The fence choice is read as the CLI's own --fence reads it,
// so a wrong name is refused when the first file loads, before any binary is found or fetched, where the CLI's own
// refusal would come after both.
//   CI                      "true" on a hosted runner, as GitHub sets it; an offline binary then fails, never skips
//   VERBATIM_E2E_HARNESS    the one pinned harness a run is the subject of; absent, every pin
//   VERBATIM_E2E_FENCE      the fence choice; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into

import { test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { once } from "es-toolkit";
import { fenceOption } from "../../../src/cli/app/util.ts";
import {
  type Binary,
  type Harness,
  printHarnessRef,
} from "../../../src/harnesses/contract/records.ts";
import { fetchForFence } from "../../../src/profile/build/build.ts";
import type { Fence } from "../../../src/profile/store/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { type Pin, pinsOf } from "../../helpers/repo/pins.ts";
import { disposition, resolveBinary, unfetchedTest } from "./binary.ts";

const HOME = process.env.HOME ?? "";
const PINS_FILE = join(import.meta.dir, "..", "release", "pins.json");
// An empty variable is an absent one, as the other four are read.
const FENCE_GIVEN = process.env.VERBATIM_E2E_FENCE;

/** What a proof outside the harness test runs with: the tier's fence, the harness's pin, and its binary at that pin. */
export interface Proof {
  readonly fence: Exclude<Fence, "none">;
  readonly pin: Pin;
  readonly binary: Binary;
}

function givenDir(variable: string): string | undefined {
  const value = process.env[variable];

  return value === undefined || value === "" ? undefined : resolve(value);
}

// The subject is held to the pins here, before any fence work, so a misspelled name refuses rather than skipping
// every proof in silence.
function subjectOf(name: string | undefined, pins: readonly Pin[]): string | undefined {
  if (name === undefined || name === "") return undefined;
  if (!pins.some((pin) => pin.plugin.name === name)) {
    throw new Error(
      `VERBATIM_E2E_HARNESS names ${name}, which tests/e2e/release/pins.json does not pin`,
    );
  }

  return name;
}

/** The fence choice the tier's runs open: VERBATIM_E2E_FENCE as the CLI's --fence reads it, auto when absent or empty. */
export const FENCE_CHOICE = createCommand()
  .exitOverride()
  .addOption(fenceOption("the tier's runs"))
  .parse(FENCE_GIVEN === undefined || FENCE_GIVEN === "" ? [] : ["--fence", FENCE_GIVEN], {
    from: "user",
  })
  .opts().fence;

/** Whether the run is on a hosted runner, where a binary that cannot be had fails rather than skips. */
export const CI = process.env.CI === "true";

/** The pins, as tests/e2e/release/pins.json holds them (the version `latest` where the release gate rewrote the subject's). */
export const PINS: readonly Pin[] = pinsOf(readFileSync(PINS_FILE, "utf8"));

/** The one pinned harness the run is the subject of, or every pin when the variable is absent or empty. */
export const SUBJECT = subjectOf(process.env.VERBATIM_E2E_HARNESS, PINS);

/** Where a run's scratch lives, under the launcher's HOME. */
export const SCRATCH = join(HOME, "e2e");

/** Where a fetched binary lives, one folder per <name>@<pin>: the variable's, else under the scratch. */
export const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");

/** The XDG_CACHE_HOME the profiles are built into: the variable's, else the launcher HOME's. */
export const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");

/**
 * The named fence the tier's runs open, settled once per process: the choice as given, or under auto the first
 * backend whose control passes here, its image pulled first where the choice is the container. None is refused
 * before any real binary runs, since it would reach the network.
 *
 * @throws {Error} the fence named outright cannot be raised, or no fence can
 */
export const tierFence: () => Promise<Exclude<Fence, "none">> = once(async () => {
  await fetchForFence(FENCE_CHOICE, () => {});
  const { backend } = await pickFence(FENCE_CHOICE, () => {});
  if (backend.name === "none") {
    throw new Error(
      `no fence can be raised here (VERBATIM_E2E_FENCE is ${FENCE_CHOICE}); name one that works`,
    );
  }

  return backend.name;
});

/**
 * One proof of a harness outside the harness test, registered once under `name`, its disposition decided here
 * before any test registers. A proof of another harness than the run's subject registers as skipped. The fence
 * settles and the binary at the harness's pin resolves (installed, or fetched into the tier's binary folder) before
 * anything registers, so no acquisition runs inside a test's clock and no real executable runs where the tier
 * refuses the fence. A binary the tier cannot have registers as skipped or failed by the tier's rule; otherwise
 * `body` registers under `timeoutMs`.
 *
 * @throws {Error} the harness has no pin, or the fence or the fetch failed in a way the tier's rule does not judge
 */
export async function tierProof(
  plugin: Harness,
  name: string,
  timeoutMs: number,
  body: (proof: Proof) => Promise<void>,
): Promise<void> {
  if (SUBJECT !== undefined && SUBJECT !== plugin.name) {
    test.skip(`${name}: skipped, ${SUBJECT} is this run's subject`, () => {});

    return;
  }

  const pin = PINS.find((entry) => entry.plugin.name === plugin.name);
  if (pin === undefined)
    throw new Error(`${plugin.name} has no pin in tests/e2e/release/pins.json`);

  const fence = await tierFence();
  const ref = printHarnessRef({ name: plugin.name, version: pin.version });
  const resolution = await resolveBinary(plugin, pin.version, join(BINARIES, ref));
  if ("cause" in resolution) {
    unfetchedTest(name, name, disposition(resolution, CI));

    return;
  }

  test(name, () => body({ fence, pin, binary: resolution.binary }), timeoutMs);
}
