// `profile build` is what the README tells a user to run first: a profile not reported where it was written, a kept
// binary not reported, a bare name that reads PATH, or an @installed reference that fetches would each mislead the
// next step.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { escapeRegExp } from "es-toolkit";
import which from "which";
import { harness as claudeCodeHarness } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { NPM_REGISTRY_VARIABLE } from "../../../src/harnesses/contract/harness/npm.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { THREADS_VARIABLE } from "../../../src/profile/build/pool.ts";
import {
  cacheRoot,
  type OpenHistory,
  type Profile,
  profileOf,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { writeProfile } from "../../../src/profile/store/store.ts";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { CLI_CAP } from "../../helpers/host/constants.ts";
import { unreachableRegistry } from "../../helpers/host/npm.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { nonsenseClaude } from "../app/nonsense-claude.ts";
import { verbatimThrough, verbatimWith } from "../app/run.ts";

// The first CPU of this process's allowed mask, as Linux lists it (`0-3`, `2,4-7`): a restricted cpuset may leave
// CPU 0 out, so the pin names a CPU the mask allows, or none where the kernel keeps no such list.
const PINNED_CPU = existsSync("/proc/self/status")
  ? /^Cpus_allowed_list:\s*(\d+)/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1]
  : undefined;
// The cap a bun under the pin reads for the none fence, printed by that child: the one-thread case's premise.
const PINNED_CAP = `
  import { sandboxCap } from ${JSON.stringify(resolve(import.meta.dir, "..", "..", "..", "src", "profile", "build", "pool.ts"))};
  console.log(sandboxCap("none"));
`;

// Every case launches the CLI, most of them twice, so the file runs under the CLI cap; a build keeps its own.
setDefaultTimeout(CLI_CAP);

let cache: ReturnType<typeof mkdtempDisposableSync>;

beforeEach(() => {
  cache = mkdtempDisposableSync(join(tmpdir(), "verbatim-profile-build-cli-"));
});

afterEach(() => {
  cache[Symbol.dispose]();
});

// No reference means every shipped harness at its verified version, in registry order, with PATH never probed (the
// broken `claude` planted there is never run): the example is fetched (its fetch bundles the shipped script) and
// built; claude-code, next, is fetched from the registry, which here refuses, so the command fails on it by name with
// the example's line already printed. A second run on the example finds its profile present and fetches nothing.
test(
  "no arguments builds every shipped harness at its verified version in registry order without probing PATH: the example fetched and built, claude-code refused by the registry; a second run reports the profile present",
  async () => {
    const claude = nonsenseClaude(cache.path);
    const env = {
      XDG_CACHE_HOME: cache.path,
      ...claude.env,
      [NPM_REGISTRY_VARIABLE]: await unreachableRegistry(),
    };
    const path = join(cache.path, "verbatim", "profiles", "example@1.0.0", "probe-model.json");
    const binaries = join(cache.path, "verbatim", "binaries");
    const note = "; for the probe name alone (name a model string with --model)";
    const next = printHarnessRef({
      name: claudeCodeHarness.name,
      version: claudeCodeHarness.lines.current,
    });

    const first = await verbatimWith(env, "profile", "build");
    const second = await verbatimWith(env, "profile", "build", "example");

    expect(first.code).toBe(2);
    expect(first.stdout).toBe(
      `example@1.0.0 --model probe-model: profile built at ${path}; derived served; from the fetched binary under ${join(binaries, "example@1.0.0")}${note}\n`,
    );
    expect(first.stderr).toMatch(
      new RegExp(
        `\nverbatim profile build: ${escapeRegExp(next)} --model probe-model: .*ECONNREFUSED`,
      ),
    );
    expect([second.code, second.stderr]).toEqual([0, ""]);
    expect(second.stdout).toBe(
      `example@1.0.0 --model probe-model: profile present at ${path}; derived served${note}\n`,
    );
    expect((await readdir(binaries)).sort()).toEqual(["example@1.0.0"]);
    expect(existsSync(claude.marker)).toBe(false);
  },
  BUILD_CAP,
);

test(
  "--model builds one profile per string named, each line naming its key and none the probe name's note; --concurrency takes a whole number",
  async () => {
    const env = { XDG_CACHE_HOME: cache.path };
    const under = join(cache.path, "verbatim", "profiles", "example@1.0.0");

    const outcome = await verbatimWith(
      env,
      "profile",
      "build",
      "example@installed",
      "--model",
      "a-model",
      "--model",
      "b/model:1[1m]",
      "--concurrency",
      "1",
    );

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe(
      `example@1.0.0 --model a-model: profile built at ${join(under, "a-model.json")}; derived served\n` +
        `example@1.0.0 --model 'b/model:1[1m]': profile built at ${join(under, "b%2Fmodel%3A1%5B1m%5D.json")}; derived served\n`,
    );
    expect(existsSync(join(under, "probe-model.json"))).toBe(false);
  },
  2 * BUILD_CAP,
);

// The flag's value is read by its spelling, so a fraction that rounds to a whole number is refused with every
// other non-integer, then by the library's rule, so a whole number below 1 is refused too; commander names the flag
// beside the rule before any binary is probed, which the planted claude's marker would show, and nothing is built.
test.each(["0", "-1", "0.99999999999999999", "1e0", "x"])(
  "--concurrency %s is refused naming the rule, before any probe, and nothing is built",
  async (value) => {
    const claude = nonsenseClaude(cache.path);

    const outcome = await verbatimWith(
      { XDG_CACHE_HOME: cache.path, ...claude.env },
      "profile",
      "build",
      "--concurrency",
      value,
    );

    expect(outcome.code).toBe(2);
    expect(outcome.stderr).toContain(
      `option '--concurrency <n>' argument '${value}' is invalid. a whole number of sandboxes, 1 or more`,
    );
    expect(existsSync(claude.marker)).toBe(false);
    expect(existsSync(join(cache.path, "verbatim"))).toBe(false);
  },
);

// A sandbox leaf holds one permit of the fence's semaphore and nothing else, so a host with one thread, where the
// cap is one permit, still builds two strings; a leaf waiting on a permit a waiting leaf holds would stall here for
// good. taskset pins the child to one allowed CPU; the premise, that the cap then reads one permit, is read off a bun
// under the same pin before the build, which runs under the none fence the probe reads, VERBATIM_THREADS cleared for
// both children (the launcher hands the run's whole budget down, which the pin does not change, and the cap reads the
// variable ahead of the host's count). A host without taskset, or with no allowed list, has nothing to pin with.
test.skipIf(which.sync("taskset", { nothrow: true }) === null || PINNED_CPU === undefined)(
  "two model strings build under one host thread, where the fence's cap is one permit",
  async () => {
    const env = { XDG_CACHE_HOME: cache.path, [THREADS_VARIABLE]: undefined };
    const under = join(cache.path, "verbatim", "profiles", "example@1.0.0");
    const pin = ["taskset", "-c", PINNED_CPU ?? ""];

    const cap = await runCollected([...pin, "bun", "-e", PINNED_CAP], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
    });
    expect([cap.code, cap.stderr, cap.stdout]).toEqual([0, "", "1\n"]);

    const outcome = await verbatimThrough(
      pin,
      env,
      "profile",
      "build",
      "example@installed",
      "--fence",
      "none",
      "--model",
      "a-model",
      "--model",
      "b-model",
    );

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe(
      `example@1.0.0 --model a-model: profile built at ${join(under, "a-model.json")}; derived served\n` +
        `example@1.0.0 --model b-model: profile built at ${join(under, "b-model.json")}; derived served\n`,
    );
  },
  2 * BUILD_CAP,
);

test(
  "--provider builds the profile under a provider the plug-in declares, its line naming both halves of the key, and refuses one it does not",
  async () => {
    const env = { XDG_CACHE_HOME: cache.path };
    const under = join(cache.path, "verbatim", "profiles", "example@1.0.0");

    const outcome = await verbatimWith(
      env,
      "profile",
      "build",
      "example@installed",
      "--model",
      "a-model",
      "--provider",
      "example-provider",
    );

    expect(outcome.code).toBe(0);
    expect(outcome.stdout).toBe(
      `example@1.0.0 --model a-model --provider example-provider: profile built at ${join(under, "a-model@example-provider.json")}; derived served\n`,
    );
    expect(existsSync(join(under, "a-model.json"))).toBe(false);

    const refused = await verbatimWith(
      env,
      "profile",
      "build",
      "example@installed",
      "--provider",
      "nobody",
    );
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain(
      "example declares no provider nobody to build a profile under; it declares example-provider",
    );
    expect(existsSync(join(under, "probe-model@nobody.json"))).toBe(false);
  },
  BUILD_CAP,
);

test(
  "an uninstalled version reports the cache folder its binary was fetched into, which holds the binary after, the kept evidence with --keep, and nothing kept where the profile stands",
  async () => {
    const env = { XDG_CACHE_HOME: cache.path };
    const binaries = join(cache.path, "verbatim", "binaries");
    const profile = join(cache.path, "verbatim", "profiles", "example@2.0.0", "probe-model.json");
    const note = "; for the probe name alone (name a model string with --model)";

    const fetched = await verbatimWith(env, "profile", "build", "example@2.0.0");
    const kept = await verbatimWith(env, "profile", "build", "example@3.0.0", "--keep");

    expect(fetched.stdout).toBe(
      `example@2.0.0 --model probe-model: profile built at ${profile}; derived served; the verified version is example@1.0.0; from the fetched binary under ${join(binaries, "example@2.0.0")}${note}\n`,
    );
    expect(fetched.stderr.split("\n")[0]).toBe(
      `verbatim: fetching example@2.0.0 into ${join(binaries, "example@2.0.0")}`,
    );
    expect(kept.stdout).toMatch(
      new RegExp(
        "^example@3\\.0\\.0 --model probe-model: profile built at .*; derived served; the verified version is example@1\\.0\\.0; " +
          "from the fetched binary under .*binaries/example@3\\.0\\.0; evidence kept under .*kept/example@3\\.0\\.0/probe-model; for the probe name alone ",
      ),
    );
    expect((await readdir(binaries)).sort()).toEqual(["example@2.0.0", "example@3.0.0"]);
    // The evidence alone is kept: the fetched binary is the cache's one copy.
    expect(
      (await readdir(join(cache.path, "verbatim", "kept", "example@3.0.0", "probe-model"))).sort(),
    ).toEqual(["evidence"]);

    // The profile stands now, so --keep alone builds nothing and says what it kept: nothing.
    const standing = await verbatimWith(env, "profile", "build", "example@3.0.0", "--keep");
    expect(standing.stdout).toMatch(
      new RegExp(
        "^example@3\\.0\\.0 --model probe-model: profile present at .*; derived served; the verified version is example@1\\.0\\.0; " +
          "nothing kept, since no build ran \\(--rebuild builds again\\); for the probe name alone ",
      ),
    );
  },
  2 * BUILD_CAP,
);

// The hub's case: a build at a version other than the verified one whose derive is off sent the caller to GAPS.md
// for the version that serves. The line says whether the derive is served, with the open kinds when it is not, and
// names the verified version whenever the profile's is another; at the verified version it names the kinds alone.
// The profiles are hand-written and stored, so the lines read from the present path, which the built path shares.
test("a present profile's line says derived served or off with its open kinds, the verified version named whenever the profile's is another", async () => {
  const env = { XDG_CACHE_HOME: cache.path };
  const root = cacheRoot(env);
  const verified = { name: "example", version: "1.0.0" };
  const other = { name: "example", version: "2.0.0" };
  await writeProfile(root, exampleProfile({ harness: verified }, ["system", "tools"]));
  await writeProfile(root, exampleProfile({ harness: other }, ["system"]));
  await writeProfile(root, exampleProfile({ harness: other, model: "a-model" }));
  // Open under one history alone where a process body stands (the plug-in derives both histories): the line names
  // that history (GAPS continuous-history); with no process body the resumed rows are the only derive there is.
  const under = (model: string, histories: readonly OpenHistory[], process: boolean): Profile => {
    const { derived_exact: _exact, gaps, ...fields } = exampleProfile({ harness: other, model });
    // A process body stands with the session its process wrote, as the store pairs them.
    const request = { ...fields.request, process: process ? fields.request.turn : null };
    const sessions = { ...fields.sessions, process: process ? fields.sessions.turn : null };
    const open = histories.map((history, at) => ({
      kind: at === 0 ? "messages" : "tools",
      note: `user turn ${at + 2} (${history} history): differs`,
      history,
    }));

    return profileOf({ ...fields, request, sessions }, { ...gaps, open });
  };
  await writeProfile(root, under("c-model", ["continuous"], true));
  await writeProfile(root, under("r-model", ["resumed"], true));
  await writeProfile(root, under("p-model", ["resumed"], false));
  await writeProfile(root, under("m-model", ["resumed", "continuous"], true));

  const atVerified = await verbatimWith(env, "profile", "build", "example@1.0.0");
  const atOther = await verbatimWith(
    env,
    "profile",
    "build",
    "example@2.0.0",
    "--model",
    "",
    "--model",
    "a-model",
    "--model",
    "c-model",
    "--model",
    "r-model",
    "--model",
    "p-model",
    "--model",
    "m-model",
  );

  expect(atVerified.code).toBe(0);
  expect(atVerified.stdout).toBe(
    `example@1.0.0 --model probe-model: profile present at ${profilePath(root, { harness: verified, model: "probe-model" })}; derived off: open gaps system, tools; for the probe name alone (name a model string with --model)\n`,
  );
  expect(atOther.code).toBe(0);
  expect(atOther.stdout).toBe(
    `example@2.0.0 --model probe-model: profile present at ${profilePath(root, { harness: other, model: "probe-model" })}; derived off: open gaps system; the verified version is example@1.0.0\n` +
      `example@2.0.0 --model a-model: profile present at ${profilePath(root, { harness: other, model: "a-model" })}; derived served; the verified version is example@1.0.0\n` +
      `example@2.0.0 --model c-model: profile present at ${profilePath(root, { harness: other, model: "c-model" })}; derived off under continuous: open gaps messages; the verified version is example@1.0.0\n` +
      `example@2.0.0 --model r-model: profile present at ${profilePath(root, { harness: other, model: "r-model" })}; derived off under resumed: open gaps messages; the verified version is example@1.0.0\n` +
      `example@2.0.0 --model p-model: profile present at ${profilePath(root, { harness: other, model: "p-model" })}; derived off: open gaps messages; the verified version is example@1.0.0\n` +
      `example@2.0.0 --model m-model: profile present at ${profilePath(root, { harness: other, model: "m-model" })}; derived off: open gaps messages, tools; the verified version is example@1.0.0\n`,
  );
  expect(atOther.stderr).toBe("");
});

// `@latest` settles to the example's own version, the verified one: the notice says so, and the outcome line names
// the settled version as a plain reference does; the profile is present, so nothing is built.
test("@latest on a present profile gives notice of the version it settled to, the verified version here", async () => {
  const env = { XDG_CACHE_HOME: cache.path };
  const root = cacheRoot(env);
  await writeProfile(root, exampleProfile({ harness: { name: "example", version: "1.0.0" } }));

  const outcome = await verbatimWith(env, "profile", "build", "example@latest");

  expect(outcome.code).toBe(0);
  expect(outcome.stderr).toBe("verbatim: example@latest is 1.0.0, the verified version\n");
  expect(outcome.stdout).toMatch(
    /^example@1\.0\.0 --model probe-model: profile present at .*; derived served; for the probe name alone /,
  );
});

// Two faults at once: the line parses whole, the fence included, before any reference is read, and every reference
// is read before the first is built or, with none named, before any binary is probed.
test.each([
  [
    "a wrong --fence before a malformed reference",
    ["Bad@1"],
    /^verbatim profile build: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a wrong --fence before an unknown harness",
    ["nope"],
    /^verbatim profile build: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
  [
    "a wrong --fence before a later unknown harness",
    ["example@9.9.9", "nope"],
    /^verbatim profile build: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  ],
])("two faults at once: %s", async (_name, refs, stderr) => {
  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache.path },
    "profile",
    "build",
    ...refs,
    "--fence",
    "bad",
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(stderr);
});

// A plain profile build with a wrong --fence: the flag is named before anything is fetched or built.
test("a plain profile build names a wrong --fence before fetching or building anything", async () => {
  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache.path },
    "profile",
    "build",
    "--fence",
    "bad",
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    /^verbatim profile build: option '--fence <fence>' argument 'bad' is invalid\. Allowed choices are /,
  );
  expect(existsSync(join(cache.path, "verbatim"))).toBe(false);
});

test("an unknown harness or a malformed reference is refused with exit 2", async () => {
  const unknown = await verbatimWith({ XDG_CACHE_HOME: cache.path }, "profile", "build", "nope");
  const malformed = await verbatimWith(
    { XDG_CACHE_HOME: cache.path },
    "profile",
    "build",
    "Example@1",
  );

  expect(unknown.code).toBe(2);
  expect(unknown.stderr).toMatch(/^verbatim profile build: unknown harness "nope"/);
  expect(malformed.code).toBe(2);
  expect(malformed.stderr).toMatch(/^verbatim profile build: malformed harness reference/);
});

// A bare name means the verified version, fetched at the first build that needs it; a fetch the registry refuses
// fails that build loudly under its key and leaves nothing under the cache's binaries folder. The PATH holds the
// launcher alone, so no shipped harness's binary is found, which the bare name never looks for anyway.
test("profile build on a bare name fetches the verified version; a refused fetch fails the build under its key with nothing left in the cache", async () => {
  const plugin = claudeCodeHarness;
  const ref = printHarnessRef({ name: plugin.name, version: plugin.lines.current });
  const folder = join(cache.path, "verbatim", "binaries", ref);
  const bin = join(cache.path, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, "bun"));

  const outcome = await verbatimWith(
    { XDG_CACHE_HOME: cache.path, PATH: bin, [NPM_REGISTRY_VARIABLE]: await unreachableRegistry() },
    "profile",
    "build",
    plugin.name,
  );

  expect(outcome.code).toBe(2);
  expect(outcome.stderr).toMatch(
    new RegExp(
      `^verbatim: fetching ${escapeRegExp(ref)} into ${escapeRegExp(folder)}\nverbatim profile build: ${escapeRegExp(ref)} --model probe-model: .*ECONNREFUSED`,
    ),
  );
  expect(readdirSync(dirname(folder))).toEqual([]);
});
