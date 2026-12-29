// `prefetch` is what the README tells a user to run first: a profile not reported where it was written, a kept
// binary not reported, or a reference that fetches when the version is installed would each mislead the next step.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILD_CAP } from "../../helpers/constants.ts";
import { verbatimWith } from "../app/run.ts";

let cache: string;

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "verbatim-prefetch-cli-"));
});

afterEach(async () => {
  await rm(cache, { recursive: true, force: true });
});

test(
  "no arguments warms every installed harness; a second run reports the profile present",
  async () => {
    const env = { XDG_CACHE_HOME: cache };
    const path = join(cache, "verbatim", "profiles", "example@1.0.0.json");

    const first = await verbatimWith(env, "prefetch");
    const second = await verbatimWith(env, "prefetch", "example");

    expect(first.code).toBe(0);
    expect(first.stdout).toBe(`example@1.0.0: profile built at ${path}\n`);
    expect(second.stdout).toBe(`example@1.0.0: profile present at ${path}\n`);
    expect(existsSync(path)).toBe(true);
  },
  BUILD_CAP,
);

test(
  "an uninstalled version reports the removed binary by default and the kept folder with --keep",
  async () => {
    const env = { XDG_CACHE_HOME: cache };

    const removed = await verbatimWith(env, "prefetch", "example@2.0.0");
    const kept = await verbatimWith(env, "prefetch", "example@3.0.0", "--keep");

    expect(removed.stdout).toMatch(
      /^example@2\.0\.0: profile built at .*; the fetched binary was removed\n$/,
    );
    expect(kept.stdout).toMatch(
      /^example@3\.0\.0: profile built at .*; kept under .*kept\/example@3\.0\.0\n$/,
    );
    expect(existsSync(join(cache, "verbatim", "kept", "example@3.0.0", "binary"))).toBe(true);
  },
  2 * BUILD_CAP,
);

// Two faults at once: every reference is parsed before anything runs, and the fence is parsed once before the
// first reference is prefetched or, with none named, before any binary is probed. The middle case pins the order
// chosen when the command moved behind the library: the fence is parsed before the library names an unknown harness.
test.each([
  [
    "a malformed reference before a wrong --isolate",
    ["Bad@1"],
    /^verbatim prefetch: malformed harness reference/,
  ],
  [
    "a wrong --isolate before an unknown harness (the chosen order)",
    ["nope"],
    /^verbatim prefetch: --isolate takes one of /,
  ],
  [
    "a wrong --isolate before a later unknown harness",
    ["example@9.9.9", "nope"],
    /^verbatim prefetch: --isolate takes one of /,
  ],
])("two faults at once: %s", async (_name, refs, stderr) => {
  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache },
    "prefetch",
    ...refs,
    "--isolate",
    "bad",
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

// A `claude` on PATH whose --version prints no version, so that one probe fails.
function withNonsenseClaude(): Record<string, string> {
  const bin = join(cache, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "#!/bin/sh\necho nonsense\n");
  chmodSync(join(bin, "claude"), 0o755);

  return { XDG_CACHE_HOME: cache, PATH: `${bin}:${process.env.PATH ?? ""}` };
}

// A plain prefetch, which would otherwise build the example's profile, refuses before building anything when a
// probe failed, since that harness may well be installed.
test("a plain prefetch refuses when a probe failed, and builds nothing", async () => {
  const outcome = await verbatimWith(withNonsenseClaude(), "prefetch");

  expect(outcome.code).toBe(2);
  expect(outcome.stdout).toBe("");
  expect(outcome.stderr).toMatch(/^verbatim prefetch: claude-code: .*not a version/);
  expect(existsSync(join(cache, "verbatim"))).toBe(false);
});

// The same binary with a wrong --isolate: the flag is named before any binary is probed. The test above is the
// control, the probe's failure reaching the user once the flags pass.
test("a plain prefetch names a wrong --isolate before probing any binary", async () => {
  const outcome = await verbatimWith(withNonsenseClaude(), "prefetch", "--isolate", "bad");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(/^verbatim prefetch: --isolate takes one of /);
  expect(outcome.stderr).not.toMatch(/not a version/);
  expect(existsSync(join(cache, "verbatim"))).toBe(false);
});

test("an unknown harness or a malformed reference is refused with exit 2", async () => {
  const unknown = await verbatimWith({ XDG_CACHE_HOME: cache }, "prefetch", "nope");
  const malformed = await verbatimWith({ XDG_CACHE_HOME: cache }, "prefetch", "Example@1");

  expect(unknown.code).toBe(2);
  expect(unknown.stderr).toMatch(/^verbatim prefetch: unknown harness "nope"/);
  expect(malformed.code).toBe(2);
  expect(malformed.stderr).toMatch(/^verbatim prefetch: malformed harness reference/);
});
