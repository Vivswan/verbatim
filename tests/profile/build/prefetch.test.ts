// prefetch writes a profile ahead of its first use and builds from the cache's fetched binary when the version is
// not installed: a profile not written, a binary fetched outside the cache's binaries folder or fetched twice, a kept
// binary or kept evidence missing, or a rebuild that reused the old profile would each go unseen by the commands
// that read the cache.
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { modelOf } from "../../../src/atif/document/model.ts";
import type { Harness } from "../../../src/harnesses/contract/records.ts";
import { rulesDigest } from "../../../src/harnesses/contract/rules.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_PROMPT } from "../../../src/harnesses/example/harness/records.ts";
import { read as readExampleSession } from "../../../src/harnesses/example/session/read.ts";
import { probeDigest } from "../../../src/profile/build/build.ts";
import {
  type PrefetchOptions,
  type PrefetchOutcome,
  prefetch,
} from "../../../src/profile/build/prefetch.ts";
import {
  binaryDir,
  type CacheRoot,
  cacheRoot,
  keptDir,
  PROBE_MODEL,
  type ProfileFields,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";

// The name a linking plug-in gives the relative link beside its launcher.
const LINK = "link";
// The two strings of the overlap test, and how long the first string's build polls for the second string's
// profile: far over any sandbox under load, so the poll giving up reads as the strings building one after another,
// never as load.
const FIRST_STRING = "first-model";
const SECOND_STRING = "second-model";
const OVERLAP_HOLD_MS = 120_000;

function options(root: CacheRoot, overrides: Partial<PrefetchOptions> = {}): PrefetchOptions {
  return {
    root,
    models: [PROBE_MODEL],
    keep: false,
    rebuild: false,
    fence: "auto",
    notice: () => {},
    ...overrides,
  };
}

test.concurrent(
  "a current stored profile stands until --rebuild, which replaces it with a fresh build",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = await example.launch.binary();
    if (installed === undefined) throw new Error("the example binary is not installed");
    const harness = { name: "example", version: installed.version };
    const key = { harness, model: PROBE_MODEL };
    const seeded = exampleProfile({ harness });
    await writeProfile(root, seeded);

    const [kept] = await prefetch(example, { name: "example" }, options(root));
    const stillSeeded = await readProfile(root, key);
    const [rebuilt] = await prefetch(
      example,
      { name: "example" },
      options(root, { rebuild: true }),
    );
    const fresh = await readProfile(root, key);

    expect(kept).toMatchObject({ key, built: false });
    expect(kept.path).toBe(profilePath(root, key));
    expect(stillSeeded.prompt.text).toBe(seeded.prompt.text);
    expect(rebuilt.built).toBe(true);
    expect(fresh.prompt.text).toBe(EXAMPLE_PROMPT);
  },
  BUILD_CAP,
);

// A stored profile under another probe digest or another rules digest is unproven under the current rules, so a
// plain prefetch builds it afresh, where one under the current digests stands; nothing else in the unit tier drives
// prefetch's own reading, so each digest is moved alone.
const STALE_DIGESTS: readonly [name: string, overrides: Partial<ProfileFields>][] = [
  ["another probe digest", { probe_digest: "sha256:0" }],
  ["another rules digest", { rules_digest: "sha256:0" }],
];

test.concurrent.each(STALE_DIGESTS)(
  "a stored profile built under %s is replaced by a plain prefetch, and the replacement then stands",
  async (_name, overrides) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = await example.launch.binary();
    if (installed === undefined) throw new Error("the example binary is not installed");
    const harness = { name: "example", version: installed.version };
    const key = { harness, model: PROBE_MODEL };
    await writeProfile(root, exampleProfile({ harness, ...overrides }));

    const [replaced] = await prefetch(example, { name: "example" }, options(root));
    const fresh = await readProfile(root, key);
    const [kept] = await prefetch(example, { name: "example" }, options(root));

    expect(replaced).toMatchObject({ key, built: true, fetched: undefined });
    expect(fresh.probe_digest).toBe(probeDigest(example, PROBE_MODEL));
    expect(fresh.rules_digest).toBe(rulesDigest(example.name));
    expect(kept).toMatchObject({ key, built: false });
  },
  BUILD_CAP,
);

test.concurrent("latest is settled through the plug-in into a version before the cache is read, and a profile stored under that version is reported without a fetch", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
  const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
  const harness = { name: "example", version: "9.9.7" };
  const fetched: string[] = [];
  const plugin = {
    ...example,
    launch: {
      ...example.launch,
      latest: async () => harness.version,
      fetch: async (version: string, into: string) => {
        fetched.push(version);

        return example.launch.fetch(version, into);
      },
    },
  };
  await writeProfile(root, exampleProfile({ harness }));

  const [outcome] = await prefetch(plugin, { name: "example", version: "latest" }, options(root));

  expect(outcome).toMatchObject({ key: { harness, model: PROBE_MODEL }, built: false });
  expect(outcome.path).toBe(profilePath(root, { harness, model: PROBE_MODEL }));
  expect(fetched).toEqual([]);
});

test.concurrent(
  "a version that is not installed is fetched for the build into the cache's binaries folder, named in the outcome, where the binary stays once the profile exists",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const folder = binaryDir(root, { name: "example", version: "9.9.9" });

    const [outcome] = await prefetch(example, { name: "example", version: "9.9.9" }, options(root));
    const profile = await readProfile(root, outcome.key);

    expect(outcome).toMatchObject({ built: true, fetched: folder, kept: undefined });
    expect(dirname(profile.binary)).toBe(realpathSync(folder));
    expect(existsSync(profile.binary)).toBe(true);
    expect(existsSync(keptDir(root, outcome.key))).toBe(false);
  },
  BUILD_CAP,
);

test.concurrent(
  "--keep keeps a fetched binary folder with its relative launcher link resolving, replaces the evidence whole each time, and keeps the binary folder when the build ran from it, by its path or through a link",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    // A plug-in that links its launcher at the folder's top by a relative path, as codex's fetch does, and
    // remembers the launcher's name.
    let launcher = "";
    const linking: Harness = {
      ...example,
      launch: {
        ...example.launch,
        fetch: async (version, into) => {
          const binary = await example.launch.fetch(version, into);
          launcher = basename(binary.path);
          symlinkSync(launcher, join(into, LINK));

          return binary;
        },
      },
    };

    const [outcome] = await prefetch(
      linking,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );
    const kept = keptDir(root, outcome.key);
    const folder = binaryDir(root, outcome.key.harness);
    expect(outcome).toMatchObject({ built: true, fetched: folder, kept });
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
    expect(
      existsSync(
        join(
          kept,
          "evidence",
          "run-1",
          example.probe(PROBE_MODEL)[0]?.name ?? "",
          "1-user",
          "requests.jsonl",
        ),
      ),
    ).toBe(true);
    // The link is copied as the relative path it was, so it resolves inside the kept folder once the fetched
    // directory is gone; one resolved against that directory would dangle.
    expect(readlinkSync(join(kept, "binary", LINK))).toBe(launcher);
    expect(existsSync(join(kept, "binary", LINK))).toBe(true);

    await writeFile(join(kept, "evidence", "stale"), "");
    const [again] = await prefetch(
      linking,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );
    expect(again).toMatchObject({ built: true, fetched: folder, kept });
    expect(existsSync(join(kept, "evidence", "stale"))).toBe(false);

    // The kept binary on PATH is the installed one, found by its own path, through a link outside the kept folder,
    // or by a relative path (a relative PATH entry): a build that ran from it keeps it, replacing the evidence alone.
    const link = join(scratch.path, "tools", "example");
    mkdirSync(join(scratch.path, "tools"));
    symlinkSync(join(kept, "binary", launcher), link);
    for (const path of [join(kept, "binary", launcher), link, relative(process.cwd(), link)]) {
      const onPath: Harness = {
        ...linking,
        launch: { ...linking.launch, binary: async () => ({ path, version: "9.9.8" }) },
      };
      await writeFile(join(kept, "evidence", "stale"), "");
      const [fromKept] = await prefetch(
        onPath,
        { name: "example", version: "9.9.8" },
        options(root, { keep: true }),
      );
      expect(fromKept).toMatchObject({ built: true, fetched: undefined, kept });
      expect(existsSync(join(kept, "binary", launcher))).toBe(true);
      expect(readlinkSync(join(kept, "binary", LINK))).toBe(launcher);
      expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
    }
  },
  5 * BUILD_CAP,
);

test.concurrent(
  "--keep on the installed version builds and keeps the evidence, with the binary left where it is, on an empty cache and over an earlier kept binary folder, which goes",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });

    const [first] = await prefetch(example, { name: "example" }, options(root, { keep: true }));
    expect(first).toMatchObject({ built: true, fetched: undefined });
    expect(existsSync(join(keptDir(root, first.key), "binary"))).toBe(false);

    // An earlier build's kept binary folder, which the installed binary is not under: it goes with the rest.
    const earlier = join(keptDir(root, first.key), "binary");
    mkdirSync(earlier, { recursive: true });
    await writeFile(join(earlier, "stale"), "");

    const [outcome] = await prefetch(example, { name: "example" }, options(root, { keep: true }));
    const kept = keptDir(root, outcome.key);

    expect(outcome).toMatchObject({ built: true, fetched: undefined, kept });
    expect(existsSync(join(kept, "binary"))).toBe(false);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
  },
  2 * BUILD_CAP,
);

test("a reference with no version and no installed binary is refused naming the version form", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
  const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
  const uninstalled = { ...example, launch: { ...example.launch, binary: async () => undefined } };

  await expect(prefetch(uninstalled, { name: "example" }, options(root))).rejects.toThrow(
    "no installed example binary; name a version as example@<version>; the verified version is example@1.0.0",
  );
});

// `latest` is settled out of the caller's sight, so the settle is one notice line naming the version it came to:
// at the verified version it says so, at another it names the verified one, so a caller who built at latest never
// opens GAPS.md to learn which version the derive is exact at. A named version draws no line: its caller read the
// refusal or the notice that named it.
test(
  "a latest reference gives notice of the version it settled to, the verified version named when it is another; a named version gives none",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const lines: string[] = [];
    const noticed = options(root, { notice: (line) => lines.push(line) });
    await writeProfile(root, exampleProfile({ harness: { name: "example", version: "1.0.0" } }));
    await writeProfile(root, exampleProfile({ harness: { name: "example", version: "2.0.0" } }));
    const newer = { ...example, launch: { ...example.launch, latest: async () => "2.0.0" } };

    await prefetch(example, { name: "example", version: "latest" }, noticed);
    await prefetch(newer, { name: "example", version: "latest" }, noticed);
    await prefetch(example, { name: "example", version: "2.0.0" }, noticed);

    expect(lines).toEqual([
      "example@latest is 1.0.0, the verified version",
      "example@latest is 2.0.0; the verified version is example@1.0.0",
    ]);
  },
  BUILD_CAP,
);

// The outcome carries the profile it reports on, built or present, and the version the plug-in is verified at, so
// a caller reads whether the derive is served, and against which version, from the outcome alone.
test(
  "an outcome carries the profile reported, the stored one where none was built, and the verified version",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const harness = { name: "example", version: "2.0.0" };
    const stored = exampleProfile({ harness }, ["system"]);
    await writeProfile(root, stored);

    const [present] = await prefetch(example, harness, options(root));
    const [built] = await prefetch(example, harness, options(root, { rebuild: true }));

    expect(present).toMatchObject({ built: false, verified: "1.0.0" });
    expect(present.profile).toEqual(stored);
    expect(built).toMatchObject({ built: true, verified: "1.0.0" });
    expect(built.profile).toEqual(await readProfile(root, { harness, model: PROBE_MODEL }));
    expect(built.profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "several model strings build one profile each from one fetch of the binary, present ones standing, --keep keeps each build's evidence under its own key, and a later prefetch of the version builds from the cached binary without a fetch",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const harness = { name: "example", version: "9.9.6" };
    const fetched: string[] = [];
    const plugin: Harness = {
      ...example,
      launch: {
        ...example.launch,
        fetch: async (version, into) => {
          fetched.push(version);

          return example.launch.fetch(version, into);
        },
      },
    };
    await writeProfile(root, exampleProfile({ harness, model: "present-model" }));

    const outcomes = await prefetch(
      plugin,
      { name: "example", version: "9.9.6" },
      options(root, { models: ["present-model", "a-model", "b/model:1[1m]"] }),
    );

    expect(fetched).toEqual(["9.9.6"]);
    expect(outcomes.map((outcome) => [outcome.key.model, outcome.built])).toEqual([
      ["present-model", false],
      ["a-model", true],
      ["b/model:1[1m]", true],
    ]);
    for (const outcome of outcomes) {
      expect(outcome.key.harness).toEqual(harness);
      // Built from the fetched binary; a stored profile needed no binary.
      expect(outcome.built ? outcome.fetched : undefined).toBe(
        outcome.built ? binaryDir(root, harness) : undefined,
      );
      expect((await readProfile(root, outcome.key)).model).toBe(outcome.key.model);
    }
    expect(
      (await readProfile(root, { harness, model: "a-model" })).request.turn.body,
    ).toMatchObject({
      model: "{model}",
    });

    const kept = await prefetch(
      plugin,
      { name: "example", version: "9.9.6" },
      options(root, { keep: true, models: ["a-model", "b/model:1[1m]"] }),
    );
    expect(fetched).toEqual(["9.9.6"]);
    expect(kept.map((outcome) => outcome.built && outcome.kept)).toEqual([
      keptDir(root, { harness, model: "a-model" }),
      keptDir(root, { harness, model: "b/model:1[1m]" }),
    ]);
    for (const outcome of kept) {
      const folder = outcome.built ? outcome.kept : undefined;
      expect((await readdir(join(folder ?? "", "evidence"))).sort()).toEqual(["run-1", "run-2"]);
    }
  },
  4 * BUILD_CAP,
);

// The strings' builds run at once: the first string's build holds between its stages, outside any permit, until
// the second string's profile stands in the cache, so the second string's build ends first by construction, and
// the outcomes and `each` still read in the strings' order. A poll that gives up fails the build, which only strings
// building one after another do; a hold inside a permit would starve a one-permit fence, which the CLI test under
// one host thread covers.
test.concurrent(
  "the strings build at once from one fetch, and the outcomes come back and are reported in the strings' order whichever build ended first",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const harness = { name: "example", version: "9.9.4" };
    const firstProfile = profilePath(root, { harness, model: FIRST_STRING });
    const secondProfile = profilePath(root, { harness, model: SECOND_STRING });
    const fetched: string[] = [];
    const reported: string[] = [];
    let held = false;
    const plugin: Harness = {
      ...example,
      launch: {
        ...example.launch,
        fetch: async (version, into) => {
          fetched.push(version);

          return example.launch.fetch(version, into);
        },
      },
      session: {
        ...example.session,
        exemplars: async (files) => {
          const [path] = files.paths;
          const model =
            path === undefined ? undefined : modelOf((await readExampleSession(path)).trajectory);
          if (model === FIRST_STRING && !held) {
            held = true;
            await expect
              .poll(() => existsSync(secondProfile), { timeout: OVERLAP_HOLD_MS })
              .toBe(true);
          }

          return example.session.exemplars(files);
        },
      },
    };

    const outcomes = await prefetch(
      plugin,
      { name: "example", version: "9.9.4" },
      options(root, {
        models: [FIRST_STRING, SECOND_STRING],
        each: (outcome) => reported.push(outcome.key.model),
      }),
    );
    const [first, second] = await Promise.all([stat(firstProfile), stat(secondProfile)]);

    expect(fetched).toEqual(["9.9.4"]);
    expect(second.mtimeMs).toBeLessThan(first.mtimeMs);
    expect(outcomes.map((outcome) => [outcome.key.model, outcome.built])).toEqual([
      [FIRST_STRING, true],
      [SECOND_STRING, true],
    ]);
    expect(reported).toEqual([FIRST_STRING, SECOND_STRING]);
  },
  2 * BUILD_CAP,
);

test.concurrent("the stored profile is reported before prefetch rejects with the fetch error message: a stored profile of an uninstalled version comes through each, the missing one's fetch fails, and the rejection is the fetch's own", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
  const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
  const harness = { name: "example", version: "9.9.5" };
  await writeProfile(root, exampleProfile({ harness, model: "a-model" }));
  const offline: Harness = {
    ...example,
    launch: {
      ...example.launch,
      fetch: async () => {
        throw new Error("the registry is unreachable");
      },
    },
  };
  const seen: PrefetchOutcome[] = [];

  await expect(
    prefetch(
      offline,
      { name: "example", version: "9.9.5" },
      options(root, { models: ["a-model", "b-model"], each: (outcome) => seen.push(outcome) }),
    ),
  ).rejects.toThrow("the registry is unreachable");

  expect(seen.map((outcome) => [outcome.key.model, outcome.built])).toEqual([["a-model", false]]);
});

test.concurrent("a named version with its profile stored is reported without a fetch even when the executable on PATH fails its probe; with no version named the probe's failure is the reference's", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
  const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
  const harness = { name: "example", version: "9.9.4" };
  await writeProfile(root, exampleProfile({ harness }));
  const broken: Harness = {
    ...example,
    launch: {
      ...example.launch,
      binary: async () => {
        throw new Error("example --version printed no version");
      },
      fetch: async () => {
        throw new Error("no fetch was expected");
      },
    },
  };

  const [outcome] = await prefetch(broken, { name: "example", version: "9.9.4" }, options(root));
  expect(outcome).toMatchObject({ key: { harness, model: PROBE_MODEL }, built: false });
  await expect(prefetch(broken, { name: "example" }, options(root))).rejects.toThrow(
    "example --version printed no version",
  );
});
