// `harnesses` lists the registry in its order with the state of each binary here (installed with its version,
// absent, or a probe that failed), never ending at one broken probe, and reads no cache; `inventory` lists what the
// cache holds by version; `resolveHarness` settles a reference against this
// machine: a bare name to the verified version with PATH unread, `@installed` to the binary on PATH, a named version
// to itself with that binary only when it reports it, and refuses what only `profile build` settles; `binaryFor`
// fetches a version the settle took from no binary on PATH once, on the first need; a settled record edited to name
// another version beside its binary is refused by type before anything runs.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { attemptAsync, escapeRegExp } from "es-toolkit";
import { split } from "shlex";
import {
  harnesses,
  inventory,
  MismatchedHarnessError,
  profileShow,
  request,
  resolveHarness,
} from "../../../src/api/entry/index.ts";
import { binaryFor, bindHarness, profileFor } from "../../../src/api/profile/harnesses.ts";
import { program } from "../../../src/cli/app/program.ts";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { INSTALLED, printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as exampleHarness } from "../../../src/harnesses/example/harness/harness.ts";
import { cachedBinary } from "../../../src/profile/store/binaries.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import {
  binaryDir,
  cacheRoot,
  keptDir,
  PROBE_MODEL,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { nonsenseClaude } from "../../cli/app/nonsense-claude.ts";
import {
  CLAUDE_BINARY,
  claudeStub,
  publishedClaude,
  tarballPath,
} from "../../harnesses/claude-code/launch/fixtures.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { type FolderScope, folderScope, onPath, withVariable } from "../../helpers/host/env.ts";
import { expectUnfetched, unreachableRegistry, withRegistry } from "../../helpers/host/npm.ts";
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

// A bare name is the verified version, whatever PATH holds: the probe never runs, so a broken `claude` there is not
// met. `@installed` is that binary at the version it reports, and refused with none on PATH; a named version takes
// the binary on PATH when it reports that version, and a probe that fails under a named version is no binary, since
// the version is fetched or stored either way.
test("resolveHarness settles a bare name to the verified version without reading PATH, @installed to the binary on PATH or refuses, and a named version to itself with that binary only when it reports it", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-settle-"));
  const plugin = claudeCodeHarness;
  const verified = { name: plugin.name, version: plugin.lines.current };
  const broken = nonsenseClaude(scratch.path);
  const stubbed = join(scratch.path, "stub");
  mkdirSync(stubbed);
  writeFileSync(
    join(stubbed, CLAUDE_BINARY),
    `#!/bin/sh\n${claudeStub(verified.version).script}\n`,
    {
      mode: 0o755,
    },
  );
  const stub = { path: join(stubbed, CLAUDE_BINARY), version: verified.version };
  const settle = (path: string, version?: string) =>
    onPath(path, () =>
      resolveHarness({
        harness: { name: plugin.name, ...(version === undefined ? {} : { version }) },
      }),
    );

  expect(await settle(broken.env.PATH)).toEqual({ ...verified, binary: undefined });
  expect(existsSync(broken.marker)).toBe(false);

  expect(await settle(stubbed, INSTALLED)).toEqual({ ...verified, binary: stub });
  await expect(settle("", INSTALLED)).rejects.toThrow(
    `no installed ${plugin.name} binary on PATH; ${plugin.name} alone is the verified version ${printHarnessRef(verified)}`,
  );

  expect(await settle(stubbed, verified.version)).toEqual({ ...verified, binary: stub });
  expect(await settle(stubbed, "9.9.9")).toEqual({
    name: plugin.name,
    version: "9.9.9",
    binary: undefined,
  });
  expect(await settle(broken.env.PATH, verified.version)).toEqual({
    ...verified,
    binary: undefined,
  });
  expect(existsSync(broken.marker)).toBe(true);
});

/** What the CLI's own tree makes of a hinted command: the leaf its words reach, that leaf's branch, arguments and options. */
interface HintedParse {
  readonly command: string;
  readonly branch: string | undefined;
  readonly args: readonly unknown[];
  readonly options: Readonly<Record<string, unknown>>;
}

// The parse reached an action, which the hook ends it ahead of.
class ParsedHint extends Error {}

// The command a refusal hints between backticks, its words split as a shell splits them, as the CLI's own tree
// parses it: the leaf the words reach, read in the action hook, which ends the parse ahead of the action. Words
// the tree refuses (a flag no command has) reject as commander refuses them.
async function hintedParse(message: string): Promise<HintedParse> {
  const words = split(/`verbatim ([^`]+)`/.exec(message)?.[1] ?? "");
  const root = program();
  let parsed: HintedParse | undefined;
  root.hook("preAction", (_root, leaf) => {
    parsed = {
      command: leaf.name(),
      branch: leaf.parent?.name(),
      args: leaf.processedArgs,
      options: leaf.opts(),
    };
    throw new ParsedHint();
  });
  await root.parseAsync(words, { from: "user" }).catch((error: unknown) => {
    if (!(error instanceof ParsedHint)) throw error;
  });
  if (parsed === undefined)
    throw new Error(`the CLI reached no action for ${JSON.stringify(words)}`);

  return parsed;
}

// A version the settle took from no binary on PATH is fetched as `profile build` fetches one: into the cache's
// binaries folder on the first need, the tarball route alone asked since the version is known, and handed back
// from there after without a fetch. A fetch the registry refuses is a refusal naming the version and, between
// backticks, the command that fetches it ahead, one the CLI's own tree parses as `profile build` of the bare name
// under --rebuild, with nothing left under the binaries folder; a version the registry does not serve (404) is
// refused without the retry, since the command would meet the same answer; a binary the settle took from PATH is
// handed back as it is.
test("binaryFor fetches the settled version once and hands it back after; a refused fetch names the version and profile build and leaves nothing, an unserved version the failure alone; a binary taken from PATH fetches nothing", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-fetch-"));
  const plugin = claudeCodeHarness;
  const verified = { name: plugin.name, version: plugin.lines.current };
  const ref = printHarnessRef(verified);
  const folder = binaryDir(cacheRoot(process.env), verified);
  const bound = bindHarness({ ...verified, binary: undefined });
  const lines: string[] = [];
  const hear = (line: string): void => {
    lines.push(line);
  };

  const [refused] = await withVariable(NPM_REGISTRY_VARIABLE, await unreachableRegistry(), () =>
    attemptAsync(() => binaryFor(bound, hear)),
  );
  expectUnfetched(refused, verified);
  // The parse whole: the leaf, its one argument, and its options with nothing past the defaults and --rebuild.
  expect(await hintedParse((refused as Error).message)).toEqual({
    command: "build",
    branch: "profile",
    args: [[plugin.name]],
    options: { model: [], fence: "auto", rebuild: true },
  });
  expect(lines).toEqual([`fetching ${ref} into ${folder}`]);
  expect(readdirSync(dirname(folder))).toEqual([]);

  lines.length = 0;
  await expect(withRegistry({}, () => binaryFor(bound, hear))).rejects.toThrow(
    new RegExp(`^the ${escapeRegExp(ref)} binary could not be fetched: .* answered 404$`),
  );
  expect(lines).toEqual([`fetching ${ref} into ${folder}`]);
  expect(readdirSync(dirname(folder))).toEqual([]);

  lines.length = 0;
  const routes = await publishedClaude(scratch.path, verified.version);
  const [first, again, requested] = await withRegistry(routes, async (asked) => [
    await binaryFor(bound, hear),
    await binaryFor(bound, hear),
    [...asked],
  ]);

  expect(first).toEqual({ path: join(folder, CLAUDE_BINARY), version: verified.version });
  expect(again).toEqual(first);
  expect(requested).toEqual([tarballPath(verified.version)]);
  expect(lines).toEqual([`fetching ${ref} into ${folder}`]);

  const taken = { path: join(scratch.path, CLAUDE_BINARY), version: verified.version };
  expect(await binaryFor(bindHarness({ ...verified, binary: taken }), hear)).toBe(taken);
  expect(lines).toHaveLength(1);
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

// The example ships its binary in the package, so it is the one plug-in the unit tier finds on PATH's side: a bare
// name still means the verified version from the cache, `@installed` and the verified version named take the shipped
// script, since it reports that version, and another version takes nothing, the cache's to fetch.
test("resolveHarness settles a bare name to the verified version with no binary, @installed and that version named to the shipped script, another version to none, and refuses latest and an unknown name", async () => {
  const shipped = await exampleHarness.launch.binary();

  expect(await resolveHarness({ harness: { name: "example" } })).toEqual({
    name: "example",
    version: "1.0.0",
    binary: undefined,
  });
  expect(await resolveHarness({ harness: { name: "example", version: INSTALLED } })).toEqual({
    name: "example",
    version: "1.0.0",
    binary: shipped,
  });
  expect(await resolveHarness({ harness: { name: "example", version: "1.0.0" } })).toEqual({
    name: "example",
    version: "1.0.0",
    binary: shipped,
  });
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
  const example = await resolveHarness({ harness: { name: "example", version: INSTALLED } });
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
// ones, so it is no profile: rebuilt on first use with a line naming what changed (the probe case is the control that
// the probe digest invalidates as before), from the version's binary, the cache's fetched one here.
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
// current build reads: it is stale by its shape, as a moved digest makes one stale, with no third path. profileFor
// rebuilds the file on first use, the notice naming it.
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
