// `profile check` compares a rebuild with the profile stored for the version, built moments or nights before: a
// healthy rebuild reported as drift, or a changed prompt reported as none, would each break that reading.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import type { SuiteFixture } from "../../helpers/profile/example.ts";
import { verbatim } from "../app/run.ts";
import { fixture } from "./commands.ts";

let fx: SuiteFixture;

beforeAll(async () => {
  fx = await fixture();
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
    const root = cacheRoot(process.env);
    const stored = await readProfile(root, {
      harness: { name: "example", version: "1.0.0" },
      model: "probe-model",
    });
    await writeProfile(root, {
      ...stored,
      prompt: { ...stored.prompt, text: `${stored.prompt.text} Be brief.` },
    });
    try {
      const outcome = await verbatim("profile", "check", "example");

      expect(outcome.code).toBe(1);
      expect(outcome.stdout).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
      expect(outcome.stdout).toContain("- Be brief.\n".slice(1));
    } finally {
      await writeProfile(root, stored);
    }
  },
  BUILD_CAP,
);

// Two faults at once: the line parses whole before the harness settles, and the harness before the profile is read.
test.each([
  [
    "a wrong --isolate before an unknown harness",
    "nope",
    /^verbatim profile check: option '--isolate <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a wrong --isolate before a missing profile",
    "example@9.9.9",
    /^verbatim profile check: option '--isolate <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
])("two faults at once: %s", async (_name, harness, stderr) => {
  const outcome = await verbatim("profile", "check", harness, "--isolate", "bad");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

test("a version with no profile is refused naming the prefetch command", async () => {
  const outcome = await verbatim("profile", "check", "example@4.4.4");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    /^verbatim profile check: no profile for example@4\.4\.4 under the model probe-model at .*; run `verbatim prefetch example@4\.4\.4 --model probe-model`\n$/,
  );
});

// The key governs both the stored read and the rebuild: drift planted under one model shows under that model alone.
test(
  "--model checks the profile stored under that model string: drift planted there is reported, and the probe name's profile beside it stays clean",
  async () => {
    const root = cacheRoot(process.env);
    const key = { harness: { name: "example", version: "1.0.0" }, model: "probe-model" };
    const stored = await readProfile(root, key);
    await writeProfile(root, {
      ...stored,
      model: "a-model",
      prompt: { ...stored.prompt, text: `${stored.prompt.text} Be brief.` },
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
