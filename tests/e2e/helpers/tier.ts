// The release tier's environment, read once for every file of the tier: the seven variables of a run, each with its
// default, the pins, and the fence the tier's runs open. The fence choice is read as the CLI's own --fence reads it,
// so a wrong name is refused when the first file loads, before any binary is found or fetched, where the CLI's own
// refusal would come after both.
//   CI                      "true" on a hosted runner, as GitHub sets it; an offline binary then fails, never skips
//   VERBATIM_E2E_HARNESS    the one pinned harness a run is the subject of; absent, every pin
//   VERBATIM_E2E_MODEL      the one run of the subject: the probe name for the harness's own, a string its pin lists
//                           for that string's; absent, the harness's own run and every string's
//   VERBATIM_E2E_PROVIDER   the provider identity a string's run goes under, the route of a family of the subject's
//                           pin listing the string; absent or empty, the launcher's own route (and, with no run
//                           named, each family's own route for its members)
//   VERBATIM_E2E_FENCE      the fence choice; auto when absent, container on a hosted runner
//   VERBATIM_E2E_BINARIES   where a fetched binary lives, one folder per <name>@<pin>
//   VERBATIM_E2E_CACHE      the XDG_CACHE_HOME the profiles are built into

import { test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { once } from "es-toolkit";
import { fenceOption } from "../../../src/cli/app/util.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { type Binary, printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { fetchForFence } from "../../../src/profile/build/build.ts";
import { type Fence, PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { messageOf } from "../../../src/shared/error.ts";
import {
  allMembers,
  CELL_VARIABLES,
  type Cell,
  cellsOf,
  listedRun,
  type Pin,
  pinnedHarness,
  pinsOf,
  routeOfRun,
} from "../../helpers/repo/pins.ts";
import { disposition, resolveBinary, unfetchedTest } from "./binary.ts";

const HOME = process.env.HOME ?? "";
const PINS_FILE = join(import.meta.dir, "..", "release", "pins.json");
const PINS_PATH = "tests/e2e/release/pins.json";
// An empty variable is an absent one, as the others are read.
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

// The subject's pin is held to the pins here, before any fence work, so a misspelled name refuses rather than
// skipping every proof in silence; none when no subject is named.
function subjectPinOf(name: string | undefined, pins: readonly Pin[]): Pin | undefined {
  if (name === undefined || name === "") return undefined;
  try {
    return pinnedHarness(pins, name, PINS_PATH);
  } catch (error) {
    throw new Error(`${CELL_VARIABLES.harness}: ${messageOf(error)}`, { cause: error });
  }
}

// The run is held to the subject's pin the same way: a string is one harness's, so it names the subject, and the
// pin lists it; the probe name is every harness's own run.
function modelOf(model: string | undefined, subject: Pin | undefined): string | undefined {
  if (model === undefined || model === "" || model === PROBE_MODEL) {
    return model === "" ? undefined : model;
  }
  if (subject === undefined) {
    throw new Error(
      `${CELL_VARIABLES.model} names ${model} with no ${CELL_VARIABLES.harness}; a string's run is one harness's`,
    );
  }

  try {
    return listedRun(subject, model, PINS_PATH);
  } catch (error) {
    throw new Error(`${CELL_VARIABLES.model}: ${messageOf(error)}`, { cause: error });
  }
}

// A provider's run is one listed string's under one of its harness's declared identities, so a provider with no
// string's run refuses at load; the route itself (the probe name's run is the launcher's own alone, the identity held
// to the plug-in's declarations, and a string's run to a family listing it under that route, the variable absent or
// empty reading as the launcher's own) is the rule the release gate's cache key reads too, routeOfRun.
function providerOf(
  provider: string | undefined,
  subject: Pin | undefined,
  model: string | undefined,
): string | undefined {
  const named = provider === undefined || provider === "" ? undefined : provider;
  if (subject === undefined || model === undefined) {
    if (named === undefined) return undefined;

    throw new Error(
      `${CELL_VARIABLES.provider} names ${named} with no listed string's run; a provider's run is one string's under one harness`,
    );
  }

  try {
    return routeOfRun(subject, model, provider);
  } catch (error) {
    throw new Error(`${CELL_VARIABLES.provider}: ${messageOf(error)}`, { cause: error });
  }
}

/**
 * The fence choice the tier's runs open: VERBATIM_E2E_FENCE as the CLI's --fence reads it, auto when absent or empty.
 *
 * @public tier.test.ts reads it from a child through a dynamic import, which no static reader sees
 */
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

// The subject's pin, resolved once for the three selectors.
const SUBJECT_PIN = subjectPinOf(process.env[CELL_VARIABLES.harness], PINS);

/** The one pinned harness the run is the subject of, or every pin when the variable is absent or empty. */
export const SUBJECT = SUBJECT_PIN?.plugin.name;

/** The one run of the subject: the probe name, or a string the subject's pin lists; every run when the variable is absent or empty. */
export const MODEL = modelOf(process.env[CELL_VARIABLES.model], SUBJECT_PIN);

/**
 * The provider identity the string's run goes under, the route of a family of the subject's pin listing the string;
 * the launcher's own route when the variable is absent or empty.
 *
 * @public tier.test.ts reads it from a child through a dynamic import, which no static reader sees
 */
export const PROVIDER = providerOf(process.env[CELL_VARIABLES.provider], SUBJECT_PIN, MODEL);

/** Where a run's scratch lives, under the launcher's HOME. */
export const SCRATCH = join(HOME, "e2e");

/** Where a fetched binary lives, one folder per <name>@<pin>: the variable's, else under the scratch. */
export const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(SCRATCH, "binaries");

/** The XDG_CACHE_HOME the profiles are built into: the variable's, else the launcher HOME's. */
export const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");

/**
 * The cells this process runs a pin under: none for a pin other than the subject's, where one is named; else every
 * cell when no run is named, the probe name's alone when it is named, and a listed string's under the provider
 * named or the launcher's own route.
 */
export function cellRuns(pin: Pin): Cell[] {
  const harness = pin.plugin.name;
  if (SUBJECT !== undefined && harness !== SUBJECT) return [];
  if (MODEL === undefined) return cellsOf(pin, allMembers);
  if (MODEL === PROBE_MODEL) return [{ harness, model: MODEL }];

  return [
    PROVIDER === undefined
      ? { harness, model: MODEL }
      : { harness, model: MODEL, provider: PROVIDER },
  ];
}

// The backend the tier's runs open, picked once per process: the choice as given, or under auto the first whose
// control passes here. None is refused before any real binary runs, since it would reach the network.
const pickedFence: () => Promise<Exclude<Fence, "none">> = once(async () => {
  const { backend } = await pickFence(FENCE_CHOICE, () => {});
  if (backend.name === "none") {
    throw new Error(
      `no fence can be raised here (VERBATIM_E2E_FENCE is ${FENCE_CHOICE}); name one that works`,
    );
  }

  return backend.name;
});

/**
 * The named fence the tier's runs open: where the choice is the container its image is fetched on every call (a
 * store read, the pull only when the store lacks it), as every fenced run fetches, and the backend is picked once
 * per process after the first fetch, whose image its control needs.
 *
 * @throws {Error} the fence named outright cannot be raised, or no fence can
 */
export async function tierFence(): Promise<Exclude<Fence, "none">> {
  await fetchForFence(FENCE_CHOICE, () => {});

  return pickedFence();
}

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
