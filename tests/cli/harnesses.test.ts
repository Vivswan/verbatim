// `harnesses` is how a user learns what to type after `prefetch`: a plug-in missing from the table, a profile on
// disk reported absent, or a kept binary not listed would each send them to the wrong command.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESSES } from "../../src/harnesses/registry.ts";
import { cacheRoot, keptDir } from "../../src/profile/records.ts";
import { writeProfile } from "../../src/profile/store.ts";
import { exampleProfile } from "../profile/profiles.ts";
import { verbatimWith } from "./run.ts";

let cache: string;

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "verbatim-harnesses-"));
});

afterEach(async () => {
  await rm(cache, { recursive: true, force: true });
});

test("one line per plug-in, each starting with its name, and nothing on stderr", async () => {
  const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "harnesses");
  const lines = outcome.stdout.split("\n").filter((line) => line !== "");

  expect(outcome.code).toBe(0);
  expect(outcome.stderr).toBe("");
  expect(lines.map((line) => line.split(/\s+/)[0])).toEqual(HARNESSES.map((plugin) => plugin.name));
  for (const line of lines)
    expect(line).toMatch(/ {2}(installed \S+|not installed) {2}(profile \S+|no profile)/);
});

test.each(HARNESSES.map((plugin) => plugin.name))(
  "%s shows its stored profile versions and kept versions",
  async (name) => {
    const root = cacheRoot({ XDG_CACHE_HOME: cache });
    await writeProfile(root, exampleProfile({ harness: { name, version: "9.9.9" } }));
    await mkdir(keptDir(root, { name, version: "9.9.8" }), { recursive: true });

    const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "harnesses");

    expect(outcome.stdout).toMatch(
      new RegExp(`^${name} .* {2}profile 9\\.9\\.9 {2}kept 9\\.9\\.8$`, "m"),
    );
  },
);

test("an argument is refused with exit 2", async () => {
  const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "harnesses", "example");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(/^verbatim harnesses: /);
});
