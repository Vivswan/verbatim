// The release tier's environment, read once for every file of the tier: the six variables of a run, each with its
// default, the pins, and the fence the tier's runs open. The fence choice is read as the CLI's own --fence reads it,
// so a wrong name is refused when the first file loads, before any binary is found or fetched, where the CLI's own
// refusal would come after both.
//   CI                      "true" on a hosted runner, as GitHub sets it; an offline binary then fails, never skips
//   VERBATIM_E2E_HARNESS    the one pinned harness a run is the subject of; absent, every pin
//   VERBATIM_E2E_MODEL      the one run of the subject: the probe name for the harness's own, a string its pin lists
//                           for that string's; absent, the harness's own run and every string's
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
import { type Fence, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { type Pin, pinForRun, pinnedModels, pinsOf } from "../../helpers/repo/pins.ts";
import { disposition, resolveBinary, unfetchedTest } from "./binary.ts";

const HOME = process.env.HOME ?? "";
const PINS_FILE = join(import.meta.dir, "..", "release", "pins.json");
const PINS_PATH = "tests/e2e/release/pins.json";
// An empty variable is an absent one, as the other five are read.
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
// every proof in silence; the probe name is every pin's run, so the rule asks for the pin alone.
function subjectOf(name: string | undefined, pins: readonly Pin[]): string | undefined {
  if (name === undefined || name === "") return undefined;
  try {
    pinForRun(pins, name, PROBE_MODEL, PINS_PATH);
  } catch (error) {
    throw new Error(`VERBATIM_E2E_HARNESS: ${messageOf(error)}`, { cause: error });
  }

  return name;
}

// The run is held to the subject's pin the same way: a string is one harness's, so it names the subject, and the
// pin lists it; the probe name is every harness's own run.
function modelOf(
  model: string | undefined,
  subject: string | undefined,
  pins: readonly Pin[],
): string | undefined {
  if (model === undefined || model === "" || model === PROBE_MODEL) {
    return model === "" ? undefined : model;
  }
  if (subject === undefined) {
    throw new Error(
      `VERBATIM_E2E_MODEL names ${model} with no VERBATIM_E2E_HARNESS; a string's run is one harness's`,
    );
  }

  try {
    pinForRun(pins, subject, model, PINS_PATH);
  } catch (error) {
    throw new Error(`VERBATIM_E2E_MODEL: ${messageOf(error)}`, { cause: error });
  }

  return model;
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

/** The one run of the subject: the probe name, or a string the subject's pin lists; every run when the variable is absent or empty. */
export const MODEL = modelOf(process.env.VERBATIM_E2E_MODEL, SUBJECT, PINS);

/** Where a run's scratch lives, under the launcher's HOME. */
export const SCRATCH = join(HOME, "e2e");

/** Where a fetched binary lives, one folder per <name>@<pin>: the variable's, else under the scratch. */
export const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");

/** The XDG_CACHE_HOME the profiles are built into: the variable's, else the launcher HOME's. */
export const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");

/**
 * The model strings this process runs a pin under: every one when no variable names a run; the probe name alone
 * when it is named; a listed string for the subject alone, since a string's run is one harness's, so no other pin
 * is run under it.
 */
export function modelRuns(pin: Pin): string[] {
  if (MODEL === undefined) return [PROBE_MODEL, ...pinnedModels(pin)];
  if (MODEL === PROBE_MODEL || pin.plugin.name === SUBJECT) return [MODEL];

  return [];
}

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
 * before any test registers. A proof of another harness than the run's subject, or of a run under a string, which
 * proves the string alone, registers as skipped. The fence settles and the binary at the harness's pin resolves
 * (installed, or fetched into the tier's binary folder) before anything registers, so no acquisition runs inside a
 * test's clock and no real executable runs where the tier refuses the fence. A binary the tier cannot have
 * registers as skipped or failed by the tier's rule; otherwise `body` registers under `timeoutMs`.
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
  if (MODEL !== undefined && MODEL !== PROBE_MODEL) {
    test.skip(`${name}: skipped, this run is under ${MODEL}`, () => {});

    return;
  }

  const pin = PINS.find((entry) => entry.plugin.name === plugin.name);
  if (pin === undefined) throw new Error(`${plugin.name} has no pin in ${PINS_PATH}`);

  const fence = await tierFence();
  const ref = printHarnessRef({ name: plugin.name, version: pin.version });
  const resolution = await resolveBinary(plugin, pin.version, join(BINARIES, ref));
  if ("cause" in resolution) {
    unfetchedTest(name, name, disposition(resolution, CI));

    return;
  }

  test(name, () => body({ fence, pin, binary: resolution.binary }), timeoutMs);
}
