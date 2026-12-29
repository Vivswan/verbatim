// `harnesses` lists the registry in its order with the state of each binary here (installed with its version,
// absent, or a probe that failed), never ending at one broken probe, and reads no cache, so a plain `prefetch` reads
// none either; `inventory` lists what the cache holds by version; `resolveHarness` settles a reference against this
// machine, carrying the installed binary when it is of that version, and refuses what only `prefetch` settles; a
// settled record edited to name another version beside its binary is refused by type before anything runs.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  harnesses,
  inventory,
  MismatchedHarnessError,
  profileShow,
  request,
  resolveHarness,
} from "../../src/api/index.ts";
import { HARNESSES } from "../../src/harnesses/contract/registry.ts";
import { cacheRoot, keptDir } from "../../src/profile/store/records.ts";
import { writeProfile } from "../../src/profile/store/store.ts";
import { nonsenseClaude } from "../cli/app/nonsense-claude.ts";
import { onPath } from "../helpers/host/env.ts";
import { exampleProfile } from "../helpers/profile/example.ts";

let cache: string;
let previousCache: string | undefined;

beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "verbatim-api-harnesses-"));
  previousCache = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
});

afterEach(async () => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  await rm(cache, { recursive: true, force: true });
});

test("harnesses lists the registry in order with each binary's state: the example installed, the rest absent in the unit tier", async () => {
  expect(await harnesses()).toEqual(
    HARNESSES.map((plugin) => ({
      name: plugin.name,
      binary:
        plugin.name === "example" ? { state: "installed", version: "1.0.0" } : { state: "absent" },
    })),
  );
});

// A `claude` on PATH whose --version prints no version fails claude-code's probe; the listing still reports the
// example before it and codex after it, and the failure is that row's state with the probe's message.
test("a probe that fails between two that succeed is one row's state, not the listing's end", async () => {
  const statuses = await onPath(nonsenseClaude(cache).env.PATH, () => harnesses());

  expect(statuses.map((status) => [status.name, status.binary.state])).toEqual([
    ["example", "installed"],
    ["claude-code", "failed"],
    ["codex", "absent"],
    ["opencode", "absent"],
    ["antigravity", "absent"],
  ]);
  expect(statuses[1]?.binary).toMatchObject({
    message: expect.stringContaining("not a version"),
  });
});

test("inventory lists the profiles stored and the binaries kept, by plug-in in registry order, each under its version and model string", async () => {
  const root = cacheRoot(process.env);
  for (const plugin of HARNESSES) {
    const harness = { name: plugin.name, version: "9.9.9" };
    await writeProfile(root, exampleProfile({ harness }));
    await writeProfile(root, exampleProfile({ harness, model: "a-model[1m]" }));
    await mkdir(
      keptDir(root, { harness: { name: plugin.name, version: "9.9.8" }, model: "probe-model" }),
      {
        recursive: true,
      },
    );
  }

  expect(await inventory()).toEqual({
    profiles: HARNESSES.flatMap((plugin) => [
      { harness: { name: plugin.name, version: "9.9.9" }, model: "a-model[1m]" },
      { harness: { name: plugin.name, version: "9.9.9" }, model: "probe-model" },
    ]),
    kept: HARNESSES.map((plugin) => ({
      harness: { name: plugin.name, version: "9.9.8" },
      model: "probe-model",
    })),
  });
});

test("resolveHarness settles no version to the installed binary, a named one with the binary only when it is that version, and refuses latest and an unknown name", async () => {
  const installed = await resolveHarness({ harness: { name: "example" } });

  expect(installed).toMatchObject({ name: "example", version: "1.0.0" });
  expect(installed.binary?.version).toBe("1.0.0");
  expect(await resolveHarness({ harness: { name: "example", version: "9.9.9" } })).toEqual({
    name: "example",
    version: "9.9.9",
    binary: undefined,
  });
  await expect(resolveHarness({ harness: { name: "example", version: "latest" } })).rejects.toThrow(
    "settled by prefetch",
  );
  await expect(resolveHarness({ harness: { name: "nope" } })).rejects.toThrow(
    'unknown harness "nope"',
  );
});

test("a settled record whose binary is of another version is refused by type before a profile is read or built", async () => {
  const example = await resolveHarness({ harness: { name: "example" } });
  const mismatched = { ...example, version: "9.9.9" };

  const shown = await profileShow({ harness: mismatched }).then(
    () => undefined,
    (error: unknown) => error,
  );
  const requested = await request({
    harness: mismatched,
    atif: "/nonexistent/missing.atif.jsonl",
    turn: { type: "user", text: "Next." },
  }).then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(shown).toBeInstanceOf(MismatchedHarnessError);
  expect(requested).toBeInstanceOf(MismatchedHarnessError);
  expect((requested as MismatchedHarnessError).harness).toEqual({
    name: "example",
    version: "9.9.9",
  });
  expect(existsSync(join(cache, "verbatim"))).toBe(false);
});
