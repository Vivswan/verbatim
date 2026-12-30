// `harnesses` is how a user learns what to type after `prefetch`: a plug-in missing from the table, a profile on
// disk reported absent, a kept binary not listed, or a fetched binary not listed would each send them to the wrong
// command.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { cachedBinary } from "../../../src/profile/store/binaries.ts";
import { cacheRoot, keptDir } from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { nonsenseClaude } from "../app/nonsense-claude.ts";
import { verbatimWith } from "../app/run.ts";

// Every case launches the CLI and most have it probe every harness, so the file runs under the CLI cap.
setDefaultTimeout(CLI_CAP);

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
  for (const [index, line] of lines.entries()) {
    const verified = HARNESSES[index]?.verifiedVersion;

    expect(line).toMatch(
      new RegExp(
        ` {2}verified ${RegExp.escape(verified ?? "")} {2}(installed \\S+|not installed) {2}(profile \\S+|no profile)`,
      ),
    );
  }
});

test.each(HARNESSES.map((plugin) => plugin.name))(
  "%s shows its stored profile versions, kept versions, each with the model strings under it, a provider profile named by its provider, and the versions a fetched binary is cached for",
  async (name) => {
    const root = cacheRoot({ XDG_CACHE_HOME: cache });
    const harness = { name, version: "9.9.9" };
    await writeProfile(root, exampleProfile({ harness }));
    await writeProfile(root, exampleProfile({ harness, model: "claude-sonnet-4-5" }));
    await writeProfile(root, exampleProfile({ harness, provider: "openai" }));
    await mkdir(keptDir(root, { harness: { name, version: "9.9.8" }, model: "probe-model" }), {
      recursive: true,
    });
    // Fetched binaries under the plug-in's name: the example's launcher stands in for the real one.
    for (const version of ["9.9.7", "9.9.10"]) {
      await cachedBinary({ ...example, name }, version, root, () => {});
    }

    const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "harnesses");

    expect(outcome.stdout).toMatch(
      new RegExp(
        `^${name} .* {2}profile 9\\.9\\.9 \\("claude-sonnet-4-5", "probe-model", "probe-model" under openai\\) {2}kept 9\\.9\\.8 \\("probe-model"\\) {2}fetched 9\\.9\\.10 9\\.9\\.7$`,
        "m",
      ),
    );
  },
);

// A `claude` on PATH whose --version prints no version fails one probe; the rows before and after it still print,
// its own row says so, and the command refuses after the table naming the failure.
test("a probe that fails between two that succeed still prints every row, then refuses naming it", async () => {
  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache, ...nonsenseClaude(cache).env },
    "harnesses",
  );
  const lines = outcome.stdout.split("\n").filter((line) => line !== "");

  expect(outcome.code).toBe(2);
  expect(lines.map((line) => line.split(/\s+/)[0])).toEqual(HARNESSES.map((plugin) => plugin.name));
  expect(lines[0]).toMatch(/^example\s+verified 1\.0\.0\s+installed 1\.0\.0 /);
  expect(lines[1]).toMatch(/^claude-code\s+verified \S+\s+probe failed /);
  expect(lines[2]).toMatch(/^codex\s+verified \S+\s+not installed /);
  expect(outcome.stderr).toMatch(/^verbatim harnesses: claude-code: .*not a version/);
});

test("an argument is refused with exit 2", async () => {
  const outcome = await verbatimWith({ XDG_CACHE_HOME: cache }, "harnesses", "example");

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(/^verbatim harnesses: /);
});
