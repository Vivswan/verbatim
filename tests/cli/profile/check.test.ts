// `profile check` compares a rebuild with the profile stored for the version, built moments or nights before: a
// healthy rebuild reported as drift, or a changed prompt reported as none, would each break that reading.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Profile } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtProfile, type SuiteFixture } from "../../helpers/profile/example.ts";
import { fixture } from "../app/fixture.ts";
import { verbatim } from "../app/run.ts";

setDefaultTimeout(CLI_CAP);

let fx: SuiteFixture;
let exact: Profile;

beforeAll(async () => {
  fx = await fixture();
  exact = await builtProfile();
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

test(
  "right after a build there is no drift, exit 0",
  async () => {
    const outcome = await verbatim("profile", "check", "example");

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe("example@1.0.0 --model probe-model: no drift\n");
  },
  BUILD_CAP,
);

test(
  "a changed prompt in the stored profile is drift: the diff on stdout and exit 1",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, {
      ...exact,
      prompt: { ...exact.prompt, text: `${exact.prompt.text} Be brief.` },
    });

    const outcome = await verbatim("profile", "check", "example");

    expect(outcome.code).toBe(1);
    expect(outcome.stdout).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
    expect(outcome.stdout).toContain("- Be brief.\n".slice(1));
  },
  BUILD_CAP,
);

// Two faults at once: the line parses whole before the harness settles, and the harness before the profile is read.
test.each([
  [
    "a wrong --fence before an unknown harness",
    "nope",
    /^verbatim profile check: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a wrong --fence before a missing profile",
    "example@9.9.9",
    /^verbatim profile check: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
])("two faults at once: %s", async (_name, harness, stderr) => {
  const outcome = await verbatim("profile", "check", harness, "--fence", "bad");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

// The rebuild draws on the same pool as a build, so the check takes the same flag with the same parser.
test("--concurrency on profile check refuses a value that is no whole number, before any rebuild", async () => {
  const outcome = await verbatim("profile", "check", "example", "--concurrency", "x");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toContain(
    "option '--concurrency <n>' argument 'x' is invalid. a whole number of sandboxes, 1 or more",
  );
});

test("a version with no profile is refused naming the build command", async () => {
  const outcome = await verbatim("profile", "check", "example@4.4.4");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    /^verbatim profile check: no profile for example@4\.4\.4 under the model probe-model at .*; run `verbatim profile build example@4\.4\.4 --model probe-model`\n$/,
  );
});

// The key governs both the stored read and the rebuild: drift planted under one model shows under that model alone.
test(
  "--model checks the profile stored under that model string: drift planted there is reported, and the probe name's profile beside it stays clean",
  async () => {
    using cache = cacheScope();
    await writeProfile(cache.root, exact);
    await writeProfile(cache.root, {
      ...exact,
      model: "a-model",
      prompt: { ...exact.prompt, text: `${exact.prompt.text} Be brief.` },
    });

    const named = await verbatim("profile", "check", "example", "--model", "a-model");
    const plain = await verbatim("profile", "check", "example");

    expect(named.code).toBe(1);
    expect(named.stdout).toStartWith("example@1.0.0 --model a-model: drift\n");
    expect(named.stdout).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
    // The rebuild ran under the named model: nothing but the planted drift shows.
    expect(named.stdout).not.toContain("--- model");
    expect([plain.code, plain.stdout]).toEqual([
      0,
      "example@1.0.0 --model probe-model: no drift\n",
    ]);
  },
  2 * BUILD_CAP,
);
