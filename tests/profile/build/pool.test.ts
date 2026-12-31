// The build's sandboxes run at once under the fence's cap; a build that drove them one after another would pass
// every other test here, slower by the sum. A concurrency sizes the process's pool once, and the stage join throws
// the first failure in the tasks' order only after every task settled.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { availableParallelism } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { asyncNoop, withTimeout } from "es-toolkit";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import type { BuildInput } from "../../../src/profile/build/capture.ts";
import {
  ConcurrencyError,
  concurrencyOf,
  sandboxCap,
  settledInOrder,
  THREADS_VARIABLE,
} from "../../../src/profile/build/pool.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import { PROBE_MODEL } from "../../../src/profile/store/records.ts";
import { pickFence } from "../../../src/sandbox/fence/select/pick.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, exampleBinary } from "../../helpers/profile/example.ts";
import { freshPool } from "../../helpers/profile/pool.ts";

setDefaultTimeout(STORE_CAP);

// How long the first sandboxes of the overlap test hold in their seed for the rest to be seeded: far over any
// fence pick under load, so the hold expiring reads as the suites running one after another, never as load.
const OVERLAP_HOLD_MS = 120_000;
// The sandboxes the settings stage seeds after the probe stage: one per scope of the example's settings files.
const SETTINGS_SANDBOXES = Object.keys(example.settings?.files ?? {}).length;

let binary: Binary;

function input(plugin: Harness, model = PROBE_MODEL): BuildInput {
  return { ...buildInput(plugin, binary), model };
}

beforeAll(async () => {
  binary = await exampleBinary();
});

/** The sandboxes a build opened, read off the example's seed and its session files: how many seeded so far, and the most in flight at once during the probe stage. */
interface SandboxReading {
  readonly seeded: number;
  readonly peak: number;
}

// The example with its sandboxes counted: `seeded` on each seed, `ended` on each probe suite handing its files back
// (a writer member's sandbox seeds too, but hands no files back, so the peak reads the probe stage alone), and
// `hold` awaited in each seed before the example's own, given the count so far.
function countingExample(hold: (seeded: number) => Promise<void> = asyncNoop): {
  plugin: Harness;
  reading: () => SandboxReading;
} {
  // The probe stage's leaves: the two resumed runs' suites and the continuous run's, which the example derives.
  const probeLeaves = (2 + 1) * example.probe(PROBE_MODEL).length;
  let seeded = 0;
  let ended = 0;
  let peak = 0;
  const plugin: Harness = {
    ...example,
    launch: {
      ...example.launch,
      seed: async (home) => {
        seeded += 1;
        if (ended < probeLeaves) peak = Math.max(peak, seeded - ended);
        await hold(seeded);

        return example.launch.seed(home);
      },
    },
    session: {
      ...example.session,
      files: (home, id) => {
        ended += 1;

        return example.session.files(home, id);
      },
    },
  };

  return { plugin, reading: () => ({ seeded, peak }) };
}

// Each of the first seeds holds until as many sandboxes are seeded as the cap admits of the probe stage, so that
// many are in flight at once, failing the build when the hold expires, which only suites running one after another
// do. Above one run's suite count only the runs' suites at once reach that many: the two resumed runs' and the
// continuous run's. The semaphore is the process's,
// so the case runs with no sibling build beside it and the peak it reads is its own.
test(
  "the two runs' and the continuous run's suites are measured at once, as many as the fence's cap admits and never more, each in a sandbox of its own, and the build stays exact",
  async () => {
    const fence = (await pickFence("auto", () => {})).backend.name;
    const probeLeaves = (2 + 1) * example.probe(PROBE_MODEL).length;
    const together = Math.min(sandboxCap(fence), probeLeaves);
    const enoughSeeded = Promise.withResolvers<void>();
    const counted = countingExample(async (seeded) => {
      if (seeded >= together) enoughSeeded.resolve();
      if (seeded <= together) await withTimeout(() => enoughSeeded.promise, OVERLAP_HOLD_MS);
    });

    const profile = await buildProfile(input(counted.plugin));

    expect(profile.derived_exact).toBe(true);
    expect(counted.reading()).toEqual({
      seeded: probeLeaves + SUITE_TRAJECTORIES.length + SETTINGS_SANDBOXES,
      peak: together,
    });
  },
  BUILD_CAP,
);

// The pool a build's sandboxes draw permits from is the process's, one per fence, sized at its first use by the
// build's `concurrency` or the fence's cap. The none fence's entry is the case's own for its scope, so the fence,
// which runs the example unfenced, gets its first use here and the pool goes with the case: one permit runs the
// probe leaves one at a time, and a later build asking another size is refused naming both sizes, since keeping
// the pool in silence would drift the asked bound.
test(
  "concurrency sizes the fence's pool at its first use in the process: one permit runs the leaves one at a time, and a later build asking another size is refused naming both",
  async () => {
    using pool = freshPool("none");
    const counted = countingExample();

    const profile = await buildProfile({
      ...input(counted.plugin),
      fence: "none",
      concurrency: concurrencyOf(1),
    });

    expect(profile.derived_exact).toBe(true);
    expect(counted.reading()).toEqual({
      // The probe stage's leaves, the two resumed runs' and the continuous run's, then the writer's members, then
      // the settings stage's scopes.
      seeded:
        (2 + 1) * example.probe(PROBE_MODEL).length +
        SUITE_TRAJECTORIES.length +
        SETTINGS_SANDBOXES,
      peak: 1,
    });
    await expect(
      buildProfile({ ...input(example), fence: "none", concurrency: concurrencyOf(2) }),
    ).rejects.toThrow("concurrency 2 asked, the none fence's pool holds 1 permit in this process");
    void pool;
  },
  2 * BUILD_CAP,
);

// The fence's cap is of the host threads the process may use: VERBATIM_THREADS where it stands (the test launcher
// hands a run its share of the host under it, and a CLI or release binary a test spawns inherits it), else the
// host's own; one sandbox per fence-weighted thread, at most eight; any other value is refused naming both.
test("sandboxCap weighs the host threads VERBATIM_THREADS names by the fence, at most eight, takes the host's own unset, and refuses any other value by name", () => {
  expect(sandboxCap("unshare", {})).toBe(Math.min(availableParallelism(), 8));
  expect(sandboxCap("unshare", { [THREADS_VARIABLE]: "3" })).toBe(3);
  expect(sandboxCap("container", { [THREADS_VARIABLE]: "3" })).toBe(1);
  expect(sandboxCap("unshare", { [THREADS_VARIABLE]: "40" })).toBe(8);
  for (const value of ["", "0", "-1", "1.5", "abc"]) {
    expect(() => sandboxCap("unshare", { [THREADS_VARIABLE]: value })).toThrow(
      `VERBATIM_THREADS must be a whole number of 1 or more, not ${JSON.stringify(value)}`,
    );
  }
});

// The one rule a concurrency meets where a number enters (the public operations, the CLI's parser); the build takes
// the checked value alone, so nothing inside it checks again.
test("concurrencyOf takes a whole number of 1 or more and refuses the rest by name, as its own error", () => {
  expect<number[]>([concurrencyOf(1), concurrencyOf(8)]).toEqual([1, 8]);
  for (const value of [0, 1.5, -1, Number.NaN]) {
    expect(() => concurrencyOf(value)).toThrow(ConcurrencyError);
    expect(() => concurrencyOf(value)).toThrow(
      `concurrency must be a whole number of 1 or more, not ${value}`,
    );
  }
});

// The stage join: a sandbox leaf that failed first by time is not the failure the build throws, and no leaf is
// still running when it is thrown, since the build's stack then removes every sandbox's tree.
test("settledInOrder hands back every value in the tasks' order once all have settled, and throws the first failure in that order only after the later tasks settled too", async () => {
  const log: string[] = [];
  const after = async <T>(ms: number, name: string, value: T, failure?: Error): Promise<T> => {
    await sleep(ms);
    log.push(name);
    if (failure !== undefined) throw failure;

    return value;
  };
  const slow = new Error("the slow failure");
  const fast = new Error("the fast failure");

  await expect(
    settledInOrder([after(30, "c", "C"), after(1, "a", "A"), after(10, "b", "B")]),
  ).resolves.toEqual(["C", "A", "B"]);
  await expect(
    settledInOrder([
      after(30, "slow", undefined, slow),
      after(1, "fast", undefined, fast),
      after(50, "last", "L"),
    ]),
  ).rejects.toBe(slow);
  expect(log).toEqual(["a", "b", "c", "fast", "slow", "last"]);
});
