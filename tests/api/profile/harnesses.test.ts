// `harnesses` lists the registry in its order with the state of each binary here (installed with its version,
// absent, or a probe that failed), never ending at one broken probe, and reads no cache, so a plain `profile build` reads
// none either; `inventory` lists what the cache holds by version; `resolveHarness` settles a reference against this
// machine, carrying the installed binary when it is of that version, and refuses what only `profile build` settles; a
// settled record edited to name another version beside its binary is refused by type before anything runs.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  harnesses,
  inventory,
  MismatchedHarnessError,
  profileShow,
  request,
  resolveHarness,
  StaleProfileError,
} from "../../../src/api/entry/index.ts";
import { bindHarness, profileFor } from "../../../src/api/profile/harnesses.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import { cachedBinary } from "../../../src/profile/store/binaries.ts";
import {
  binaryDir,
  cacheRoot,
  type DigestKind,
  keptDir,
  PROBE_MODEL,
  type ProfileFields,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { nonsenseClaude } from "../../cli/app/nonsense-claude.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { type FolderScope, folderScope, onPath } from "../../helpers/host/env.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleProfile, olderProfileFile } from "../../helpers/profile/example.ts";

// Most cases write a store of profiles or probe every harness, so the file runs under the store cap; a build keeps its own.
setDefaultTimeout(STORE_CAP);

let cache: FolderScope;

beforeEach(() => {
  cache = folderScope("XDG_CACHE_HOME", "verbatim-api-harnesses-");
});

afterEach(() => {
  cache[Symbol.dispose]();
});

test("harnesses lists the registry in order with each plug-in's verified version and its binary's state: the example installed, the rest absent in the unit tier", async () => {
  expect(await harnesses()).toEqual(
    HARNESSES.map((plugin) => ({
      name: plugin.name,
      verified: plugin.lines.current,
      binary:
        plugin.name === "example" ? { state: "installed", version: "1.0.0" } : { state: "absent" },
    })),
  );
});

// With no binary and no version, the settle is where a caller learns the reference form; the same line names the
// verified version, so the next command needs no page. An empty PATH finds no binary of a shipped harness.
test("resolveHarness with no version and no binary refuses naming the reference form and the verified version", async () => {
  const plugin = HARNESSES.find((candidate) => candidate !== exampleHarness);
  if (plugin === undefined) throw new Error("no shipped plug-in beside the example");

  await expect(
    onPath("", () => resolveHarness({ harness: { name: plugin.name } })),
  ).rejects.toThrow(
    `no installed ${plugin.name} binary; name a version as ${plugin.name}@<version>; the verified version is ${plugin.name}@${plugin.lines.current}`,
  );
});

// A `claude` on PATH whose --version prints no version fails claude-code's probe; the listing still reports the
// example before it and codex after it, and the failure is that row's state with the probe's message.
test("a probe that fails between two that succeed is one row's state, not the listing's end", async () => {
  const statuses = await onPath(nonsenseClaude(cache.path).env.PATH, () => harnesses());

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

// Fifteen profiles written and five launchers fetched are store I/O, under the store cap.
test(
  "inventory lists the profiles stored, the evidence kept, and the binaries fetched, by plug-in in registry order, each under its version and model string",
  async () => {
    const root = cacheRoot(process.env);
    for (const plugin of HARNESSES) {
      const harness = { name: plugin.name, version: "9.9.9" };
      await writeProfile(root, exampleProfile({ harness }));
      await writeProfile(root, exampleProfile({ harness, model: "a-model[1m]" }));
      await writeProfile(root, exampleProfile({ harness, provider: "openai" }));
      await mkdir(
        keptDir(root, { harness: { name: plugin.name, version: "9.9.8" }, model: "probe-model" }),
        {
          recursive: true,
        },
      );
      // A fetched binary under the plug-in's name: the example's launcher stands in for the real one.
      await cachedBinary({ ...exampleHarness, name: plugin.name }, "9.9.7", root, () => {});
      // A folder holding no binary, and a staging sibling a killed fetch left, are no fetched versions.
      await mkdir(binaryDir(root, { name: plugin.name, version: "9.9.5" }), { recursive: true });
      await mkdir(join(dirname(binaryDir(root, harness)), `.${plugin.name}@9.9.6.abc123`));
    }

    expect(await inventory()).toEqual({
      profiles: HARNESSES.flatMap((plugin) => [
        { harness: { name: plugin.name, version: "9.9.9" }, model: "a-model[1m]" },
        { harness: { name: plugin.name, version: "9.9.9" }, model: "probe-model" },
        {
          harness: { name: plugin.name, version: "9.9.9" },
          model: "probe-model",
          provider: "openai",
        },
      ]),
      kept: HARNESSES.map((plugin) => ({
        harness: { name: plugin.name, version: "9.9.8" },
        model: "probe-model",
      })),
      binaries: HARNESSES.map((plugin) => ({ name: plugin.name, version: "9.9.7" })),
    });
  },
  STORE_CAP,
);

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
    "@latest is settled by profile build; run `verbatim profile build example@latest`, then name the version it prints; the verified version is example@1.0.0",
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
  expect(existsSync(join(cache.path, "verbatim"))).toBe(false);
});

// A profile built under other probe suites, slot rules, declared leaves, or derive rules is unproven under the current
// ones, so it is no profile: refused naming what changed and the rebuild command where no binary can rebuild it (the
// probe case is the control that the probe digest invalidates as before), rebuilt on first use where one can.
const STALE: readonly [
  name: string,
  overrides: Partial<ProfileFields>,
  changed: readonly DigestKind[],
  clause: string,
][] = [
  [
    "other probe suites, slot rules or declared leaves",
    { probe_digest: "sha256:0" },
    ["probe"],
    "the probe suites, slot rules or declared leaves changed",
  ],
  ["other derive rules", { rules_digest: "sha256:0" }, ["rules"], "the derive rules changed"],
  [
    "other probe suites and other derive rules",
    { probe_digest: "sha256:0", rules_digest: "sha256:0" },
    ["probe", "rules"],
    "the probe suites, slot rules or declared leaves and the derive rules changed",
  ],
];

test.each(STALE)(
  "profileFor refuses a stored profile built under %s when no binary is installed, naming what changed and the rebuild",
  async (_name, overrides, changed, clause) => {
    await writeProfile(cacheRoot(process.env), exampleProfile(overrides));
    const settled = {
      ...(await resolveHarness({ harness: { name: "example" } })),
      binary: undefined,
    };

    const refusal = profileFor(bindHarness(settled), PROBE_MODEL, "auto", () => {}, "run");

    await expect(refusal).rejects.toBeInstanceOf(StaleProfileError);
    await expect(refusal).rejects.toMatchObject({ changed });
    await expect(refusal).rejects.toThrow(
      `${clause} since the profile for example@1.0.0 under the model probe-model at `,
    );
    await expect(refusal).rejects.toThrow(
      "; run `verbatim profile build example@1.0.0 --model probe-model --rebuild`",
    );
  },
);

test(
  "profileFor rebuilds a stale stored profile on first use with a line saying why, and returns a current one as it is",
  async () => {
    const stale = exampleProfile({ probe_digest: "sha256:0", rules_digest: "sha256:0" });
    await writeProfile(cacheRoot(process.env), stale);
    const example = await resolveHarness({ harness: { name: "example" } });
    const notices: string[] = [];
    const hear = (line: string): void => {
      notices.push(line);
    };

    const rebuilt = await profileFor(bindHarness(example), PROBE_MODEL, "auto", hear, "run");
    const heard = notices.length;
    const again = await profileFor(bindHarness(example), PROBE_MODEL, "auto", hear, "run");

    const path = profilePath(cacheRoot(process.env), {
      harness: stale.harness,
      model: PROBE_MODEL,
    });
    expect(notices[0]).toBe(
      `the probe suites, slot rules or declared leaves and the derive rules changed since the profile of example@1.0.0 under the model probe-model was built; rebuilding ${path}`,
    );
    expect(rebuilt.probe_digest).toBe(probeDigest(exampleHarness, PROBE_MODEL));
    expect(rebuilt.rules_digest).toBe(await rulesDigest(exampleHarness.name));
    expect(rebuilt.built_at).not.toBe(stale.built_at);
    expect(again).toEqual(rebuilt);
    expect(notices).toHaveLength(heard);
  },
  BUILD_CAP,
);

// A profile file an older build wrote, its shape not the current one (here, no rules_digest), is no profile the
// current build reads: it is stale by its shape, as a moved digest makes one stale, with no third path. With no
// binary installed profileFor refuses the file, naming it and the rebuild. With one it rebuilds the file, the
// notice naming it.
test("profileFor refuses a stored file of an older build's shape as stale when no binary is installed, naming the file and the rebuild", async () => {
  const path = olderProfileFile(cacheRoot(process.env));
  const settled = {
    ...(await resolveHarness({ harness: { name: "example" } })),
    binary: undefined,
  };

  const refusal = profileFor(bindHarness(settled), PROBE_MODEL, "auto", () => {}, "run");

  await expect(refusal).rejects.toBeInstanceOf(StaleProfileError);
  await expect(refusal).rejects.toMatchObject({ changed: ["shape"], path });
  await expect(refusal).rejects.toThrow(
    `the profile's shape changed since the profile for example@1.0.0 under the model probe-model at ${path} was built; run \`verbatim profile build example@1.0.0 --model probe-model --rebuild\``,
  );
});

test(
  "profileFor rebuilds a stored file of an older build's shape on first use, the notice naming the file, and the rebuild replaces it",
  async () => {
    const path = olderProfileFile(cacheRoot(process.env));
    const example = await resolveHarness({ harness: { name: "example" } });
    const notices: string[] = [];
    const hear = (line: string): void => {
      notices.push(line);
    };

    const rebuilt = await profileFor(bindHarness(example), PROBE_MODEL, "auto", hear, "run");

    expect(notices[0]).toBe(
      `the profile's shape changed since the profile of example@1.0.0 under the model probe-model was built; rebuilding ${path}`,
    );
    expect(rebuilt.rules_digest).toBe(await rulesDigest(exampleHarness.name));
    expect(
      await readProfile(cacheRoot(process.env), { harness: rebuilt.harness, model: PROBE_MODEL }),
    ).toEqual(rebuilt);
  },
  BUILD_CAP,
);
