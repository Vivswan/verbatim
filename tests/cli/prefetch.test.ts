// `prefetch` is what the README tells a user to run first: a profile not reported where it was written, a kept
// binary not reported, or a reference that fetches when the version is installed would each mislead the next step.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILD_CAP } from "../shared/constants.ts";
import { verbatimWith } from "./run.ts";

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

test("an unknown harness or a malformed reference is refused with exit 2", async () => {
  const unknown = await verbatimWith({ XDG_CACHE_HOME: cache }, "prefetch", "nope");
  const malformed = await verbatimWith({ XDG_CACHE_HOME: cache }, "prefetch", "Example@1");

  expect(unknown.code).toBe(2);
  expect(unknown.stderr).toMatch(/^verbatim prefetch: unknown harness "nope"/);
  expect(malformed.code).toBe(2);
  expect(malformed.stderr).toMatch(/^verbatim prefetch: malformed harness reference/);
});
