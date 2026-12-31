// buildProfiles writes a profile ahead of its first use and builds from the cache's fetched binary when the version is
// not installed: a profile not written, a binary fetched outside the cache's binaries folder or fetched twice, a kept
// binary or kept evidence missing, or a rebuild that reused the old profile would each go unseen by the commands
// that read the cache.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withTimeout } from "es-toolkit";
import { modelOf } from "../../../src/atif/document/model.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import { INSTALLED, printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_PROMPT } from "../../../src/harnesses/example/harness/records.ts";
import { read as readExampleSession } from "../../../src/harnesses/example/session/read.ts";
import { SETTINGS_EVIDENCE } from "../../../src/profile/build/build.ts";
import {
  type BuildProfilesOptions,
  buildProfiles,
  type ProfileBuildOutcome,
} from "../../../src/profile/build/profiles.ts";
import { probeDigest } from "../../../src/profile/store/digest.ts";
import {
  AmbiguousLabelError,
  binaryDir,
  CATALOG_EXEMPLAR,
  type CacheRoot,
  cacheRoot,
  keptDir,
  PROBE_MODEL,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleBinary, exampleProfile, olderProfileFile } from "../../helpers/profile/example.ts";

setDefaultTimeout(STORE_CAP);

// The overlap test: the first string's build holds until the second string's build asks for its probe suites.
const FIRST_STRING = "first-model";
const SECOND_STRING = "second-model";

// The hold's limit: far over the fence's controls, the shared fetch and the in-process steps before the ask, under load.
const OVERLAP_HOLD_MS = 120_000;

function options(
  root: CacheRoot,
  overrides: Partial<BuildProfilesOptions> = {},
): BuildProfilesOptions {
  return {
    root,
    models: [PROBE_MODEL],
    keep: false,
    rebuild: false,
    fence: "auto",
    notice: () => {},
    rule: "run",
    ...overrides,
  };
}

test.concurrent(
  "a current stored profile stands until --rebuild, which replaces it with a fresh build",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = await example.launch.binary();
    if (installed === undefined) throw new Error("the example binary is not installed");
    const harness = { name: "example", version: installed.version };
    const key = { harness, model: PROBE_MODEL };
    const seeded = exampleProfile({ harness });
    await writeProfile(root, seeded);

    const [kept] = await buildProfiles(example, { name: "example" }, options(root));
    const stillSeeded = await readProfile(root, key);
    const [rebuilt] = await buildProfiles(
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

// A stored profile the keep rule reads as stale: built under another probe or rules digest, or a file of an older
// build's shape (no rules_digest), which the current build reads as no profile. A plain build replaces each, as `to`
// and `request` do through profileFor, and the replacement then stands.
const STALE_SEEDS: readonly [
  name: string,
  seed: (root: CacheRoot, harness: { name: string; version: string }) => Promise<unknown>,
][] = [
  [
    "another probe digest",
    (root, harness) => writeProfile(root, exampleProfile({ harness, probe_digest: "sha256:0" })),
  ],
  [
    "another rules digest",
    (root, harness) => writeProfile(root, exampleProfile({ harness, rules_digest: "sha256:0" })),
  ],
  ["an older build's shape", async (root, harness) => olderProfileFile(root, { harness })],
];

test.concurrent.each(STALE_SEEDS)(
  "a stored profile under %s is replaced by a plain build, and the replacement then stands",
  async (_name, seed) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = await exampleBinary();
    const harness = { name: "example", version: installed.version };
    const key = { harness, model: PROBE_MODEL };
    await seed(root, harness);

    const [replaced] = await buildProfiles(
      example,
      { name: "example", version: INSTALLED },
      options(root),
    );
    const fresh = await readProfile(root, key);
    const [kept] = await buildProfiles(
      example,
      { name: "example", version: INSTALLED },
      options(root),
    );

    expect(replaced).toMatchObject({ key, built: true, fetched: undefined });
    expect(fresh.probe_digest).toBe(probeDigest(example, PROBE_MODEL));
    expect(fresh.rules_digest).toBe(await rulesDigest(example.name));
    expect(kept).toMatchObject({ key, built: false });
  },
  BUILD_CAP,
);

test.concurrent("latest is settled through the plug-in into a version before the cache is read, and a profile stored under that version is reported without a fetch", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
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

  const [outcome] = await buildProfiles(
    plugin,
    { name: "example", version: "latest" },
    options(root),
  );

  expect(outcome).toMatchObject({ key: { harness, model: PROBE_MODEL }, built: false });
  expect(outcome.path).toBe(profilePath(root, { harness, model: PROBE_MODEL }));
  expect(fetched).toEqual([]);
});

test.concurrent(
  "a version that is not installed is fetched for the build into the cache's binaries folder, named in the outcome, where the binary stays once the profile exists",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const folder = binaryDir(root, { name: "example", version: "9.9.9" });

    const [outcome] = await buildProfiles(
      example,
      { name: "example", version: "9.9.9" },
      options(root),
    );
    const profile = await readProfile(root, outcome.key);

    expect(outcome).toMatchObject({ built: true, fetched: folder, kept: undefined });
    expect(dirname(profile.binary)).toBe(realpathSync(folder));
    expect(existsSync(profile.binary)).toBe(true);
    expect(existsSync(keptDir(root, outcome.key))).toBe(false);
  },
  BUILD_CAP,
);

test.concurrent(
  "--keep keeps each build's evidence under the key's kept folder, replaced whole each time, copies no binary, and keeps nothing where the profile stands",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const ref = { name: "example", version: "9.9.8" };

    const [outcome] = await buildProfiles(example, ref, options(root, { keep: true }));
    const kept = keptDir(root, outcome.key);
    const folder = binaryDir(root, outcome.key.harness);
    expect(outcome).toMatchObject({ built: true, fetched: folder, kept });
    // The evidence alone: the fetched binary is the cache's one copy, under its binaries folder.
    expect((await readdir(kept)).sort()).toEqual(["evidence"]);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual([
      "process",
      "run-1",
      "run-2",
      SETTINGS_EVIDENCE,
    ]);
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
    // The settings stage's readings, written as the stage ended, are the member the profile stores.
    expect(JSON.parse(await readFile(join(kept, "evidence", SETTINGS_EVIDENCE), "utf8"))).toEqual(
      outcome.profile.settings,
    );

    // The profile stands, so keep alone builds nothing and keeps nothing; the first build's evidence stays.
    await writeFile(join(kept, "evidence", "stale"), "");
    const [standing] = await buildProfiles(example, ref, options(root, { keep: true }));
    expect(standing).toMatchObject({ built: false, key: outcome.key });
    expect(existsSync(join(kept, "evidence", "stale"))).toBe(true);

    // Rebuild with keep builds again and replaces the kept folder whole.
    const [again] = await buildProfiles(example, ref, options(root, { keep: true, rebuild: true }));
    expect(again).toMatchObject({ built: true, fetched: folder, kept });
    expect(existsSync(join(kept, "evidence", "stale"))).toBe(false);
    expect((await readdir(kept)).sort()).toEqual(["evidence"]);
  },
  3 * BUILD_CAP,
);

// The settings stage runs for hours on a real harness, so what the stages read before a later failure is kept where
// --keep asked for it, under the key asked for, and the failure names the folder; without --keep nothing is kept.
test.concurrent(
  "a build that fails after its probe stage keeps the evidence read so far under the key asked for when --keep is on, names the folder in the failure, and keeps nothing without it; one that fails before any stage wrote leaves the earlier evidence standing",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const ref = { name: "example", version: "9.9.8" };
    const spec = example.settings;
    if (spec === undefined) throw new Error("the example declares no settings surface");
    const failing: Harness = {
      ...example,
      settings: {
        ...spec,
        published: async () => {
          throw new Error("the schema host is down");
        },
      },
    };
    const kept = keptDir(root, { harness: ref, model: PROBE_MODEL });

    await expect(buildProfiles(failing, ref, options(root))).rejects.toThrow(
      "the schema host is down",
    );
    expect(existsSync(kept)).toBe(false);

    await expect(buildProfiles(failing, ref, options(root, { keep: true }))).rejects.toThrow(
      `the schema host is down; the build's evidence is kept under ${kept}`,
    );
    expect((await readdir(kept)).sort()).toEqual(["evidence"]);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["process", "run-1", "run-2"]);

    // A build that fails before any stage wrote (its suites asked for here) keeps nothing, and the earlier
    // evidence under the key stands; the failure names no folder.
    const suiteless: Harness = {
      ...example,
      probe: () => {
        throw new Error("no suites today");
      },
    };
    const failure = buildProfiles(suiteless, ref, options(root, { keep: true }));
    await expect(failure).rejects.toThrow("no suites today");
    await expect(failure).rejects.not.toThrow("kept under");
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["process", "run-1", "run-2"]);
  },
  2 * BUILD_CAP,
);

test.concurrent(
  "--keep on @installed builds and keeps the evidence, with the binary left where it is, on an empty cache; with --rebuild the kept folder is replaced whole, an earlier build's binary folder gone",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = { name: "example", version: INSTALLED };

    const [first] = await buildProfiles(example, installed, options(root, { keep: true }));
    expect(first).toMatchObject({ built: true, fetched: undefined });
    expect(existsSync(join(keptDir(root, first.key), "binary"))).toBe(false);

    // An earlier build's kept binary folder, which the installed binary is not under: it goes with the rest.
    const earlier = join(keptDir(root, first.key), "binary");
    mkdirSync(earlier, { recursive: true });
    await writeFile(join(earlier, "stale"), "");

    const [outcome] = await buildProfiles(
      example,
      installed,
      options(root, { keep: true, rebuild: true }),
    );
    const kept = keptDir(root, outcome.key);

    expect(outcome).toMatchObject({ built: true, fetched: undefined, kept });
    expect(existsSync(join(kept, "binary"))).toBe(false);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual([
      "process",
      "run-1",
      "run-2",
      SETTINGS_EVIDENCE,
    ]);
  },
  2 * BUILD_CAP,
);

// A bare reference means the verified version from the cache, whatever PATH holds: the probe never runs, and the
// binary is fetched at the first build that needs it, as a named version is, into the cache's binaries folder, which
// the outcome names. The probe is counted, since a probe whose throw is swallowed (versionOnPath) builds the same as
// none: the count alone tells the two apart.
test(
  "a bare reference builds the verified version from the cache's fetched binary, the binary on PATH never probed",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    let probes = 0;
    const unprobed: Harness = {
      ...example,
      launch: {
        ...example.launch,
        binary: async () => {
          probes += 1;
          throw new Error("no probe was expected");
        },
      },
    };
    const verified = { name: "example", version: example.lines.current };
    const folder = binaryDir(root, verified);
    const lines: string[] = [];

    const [outcome] = await buildProfiles(
      unprobed,
      { name: "example" },
      options(root, { notice: (line) => lines.push(line) }),
    );

    expect(outcome).toMatchObject({
      key: { harness: verified, model: PROBE_MODEL },
      built: true,
      fetched: folder,
    });
    expect(probes).toBe(0);
    expect(lines[0]).toBe(`fetching example@1.0.0 into ${folder}`);
  },
  BUILD_CAP,
);

// `latest` is settled out of the caller's sight, so the settle is one notice line naming the version it came to:
// at the verified version it says so, at another it names the verified one, so a caller who built at latest never
// opens GAPS.md to learn which version the derive is exact at. A named version draws no line: its caller read the
// refusal or the notice that named it.
test(
  "a latest reference gives notice of the version it settled to, the verified version named when it is another; a named version gives none",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const lines: string[] = [];
    const noticed = options(root, { notice: (line) => lines.push(line) });
    await writeProfile(root, exampleProfile({ harness: { name: "example", version: "1.0.0" } }));
    await writeProfile(root, exampleProfile({ harness: { name: "example", version: "2.0.0" } }));
    const newer = { ...example, launch: { ...example.launch, latest: async () => "2.0.0" } };

    await buildProfiles(example, { name: "example", version: "latest" }, noticed);
    await buildProfiles(newer, { name: "example", version: "latest" }, noticed);
    await buildProfiles(example, { name: "example", version: "2.0.0" }, noticed);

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
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const harness = { name: "example", version: "2.0.0" };
    const stored = exampleProfile({ harness }, ["system"]);
    await writeProfile(root, stored);

    const [present] = await buildProfiles(example, harness, options(root));
    const [built] = await buildProfiles(example, harness, options(root, { rebuild: true }));

    expect(present).toMatchObject({ built: false, verified: "1.0.0" });
    expect(present.profile).toEqual(stored);
    expect(built).toMatchObject({ built: true, verified: "1.0.0" });
    expect(built.profile).toEqual(await readProfile(root, { harness, model: PROBE_MODEL }));
    expect(built.profile.derived_exact).toBe(true);
  },
  BUILD_CAP,
);

test.concurrent(
  "several model strings build one profile each from one fetch of the binary, present ones standing, --keep keeps each build's evidence under its own key, and a later build of the version builds from the cached binary without a fetch",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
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

    const outcomes = await buildProfiles(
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

    const kept = await buildProfiles(
      plugin,
      { name: "example", version: "9.9.6" },
      options(root, { keep: true, rebuild: true, models: ["a-model", "b/model:1[1m]"] }),
    );
    expect(fetched).toEqual(["9.9.6"]);
    expect(kept.map((outcome) => outcome.built && outcome.kept)).toEqual([
      keptDir(root, { harness, model: "a-model" }),
      keptDir(root, { harness, model: "b/model:1[1m]" }),
    ]);
    for (const outcome of kept) {
      const folder = outcome.built ? outcome.kept : undefined;
      expect((await readdir(join(folder ?? "", "evidence"))).sort()).toEqual([
        "process",
        "run-1",
        "run-2",
        SETTINGS_EVIDENCE,
      ]);
    }
  },
  4 * BUILD_CAP,
);

// The first string's build holds between its stages until the second string's build asks for its probe suites, as
// it does when it queues its sandboxes on the pool. The hold reads the second build's start, never its finish, which
// would measure the runner. A hold that expires fails the build, which only strings building one after another do.
test.concurrent(
  "the strings build at once from one fetch, and the outcomes come back and are reported in the strings' order",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const fetched: string[] = [];
    const reported: string[] = [];
    const secondQueued = Promise.withResolvers<void>();
    const plugin: Harness = {
      ...example,
      launch: {
        ...example.launch,
        fetch: async (version, into) => {
          fetched.push(version);

          return example.launch.fetch(version, into);
        },
      },
      // The build asks for the suites in this process; launch.env runs inside the fence under the registry's plug-in.
      probe: (model) => {
        if (model === SECOND_STRING) secondQueued.resolve();

        return example.probe(model);
      },
      session: {
        ...example.session,
        exemplars: async (files, home) => {
          const [path] = files.paths;
          const model =
            path === undefined ? undefined : modelOf((await readExampleSession(path)).trajectory);
          if (model === FIRST_STRING)
            await withTimeout(() => secondQueued.promise, OVERLAP_HOLD_MS);

          return example.session.exemplars(files, home);
        },
      },
    };

    const outcomes = await buildProfiles(
      plugin,
      { name: "example", version: "9.9.4" },
      options(root, {
        models: [FIRST_STRING, SECOND_STRING],
        each: (outcome) => reported.push(outcome.key.model),
      }),
    );

    expect(fetched).toEqual(["9.9.4"]);
    expect(outcomes.map((outcome) => [outcome.key.model, outcome.built])).toEqual([
      [FIRST_STRING, true],
      [SECOND_STRING, true],
    ]);
    expect(reported).toEqual([FIRST_STRING, SECOND_STRING]);
  },
  2 * BUILD_CAP,
);

test.concurrent("the stored profile is reported before buildProfiles rejects: a stored profile comes through each, the missing one's fetch fails, and the rejection carries the fetch's message under that model's key", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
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
  const seen: ProfileBuildOutcome[] = [];

  await expect(
    buildProfiles(
      offline,
      { name: "example", version: "9.9.5" },
      options(root, { models: ["a-model", "b-model"], each: (outcome) => seen.push(outcome) }),
    ),
  ).rejects.toThrow("example@9.9.5 --model b-model: the registry is unreachable");

  expect(seen.map((outcome) => [outcome.key.model, outcome.built])).toEqual([["a-model", false]]);
});

test.concurrent("a named version with its profile stored is reported without a fetch even when the executable on PATH fails its probe; @installed meets that failure, and a bare name asks the cache instead of PATH", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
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

  const [outcome] = await buildProfiles(
    broken,
    { name: "example", version: "9.9.4" },
    options(root),
  );
  expect(outcome).toMatchObject({ key: { harness, model: PROBE_MODEL }, built: false });
  await expect(
    buildProfiles(broken, { name: "example", version: INSTALLED }, options(root)),
  ).rejects.toThrow("example --version printed no version");
  await expect(buildProfiles(broken, { name: "example" }, options(root))).rejects.toThrow(
    "no fetch was expected",
  );
});

// A string the plug-in's listing shows as a label of an id is that id's profile: the build reads the listing
// before its runs, resolves the string through the label table under its rule (`modelUnder`, `run`), as a read of
// the store resolves it under its own, runs and stores under the id, reads the model's catalog entry under the id,
// and reports the outcome and keeps the evidence under the id's key, the notice saying so once; nothing stands
// under the label. The control is the build under the id: the same key, no notice. A later build asked under the
// label resolves it through the version's stored table first, so it finds the id's profile standing and builds
// nothing, the kept evidence left as it is, until `rebuild` asks for the replacement. A label the listing shows
// several ids under refuses naming them, as a read does.
test.concurrent(
  "a build under a label stores the profile, the kept evidence and the outcome under the id with one notice; a later label build finds it standing and replaces it only with rebuild; the id build is the control; a label under several ids refuses",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-build-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const harness = { name: "example", version: (await exampleBinary()).version };
    const labels = [
      { id: "labeled-model", label: "Labeled Model (High)" },
      { id: "pro-model", label: "Pro Model" },
      { id: "pro-model-low", label: "Pro Model" },
    ];
    const labeled: Harness = {
      ...example,
      launch: {
        ...example.launch,
        modelLabels: async () => labels,
        catalog: async (_listing, model) => ({ slug: model }),
      },
    };
    const lines: string[] = [];
    const noticed = options(root, { keep: true, notice: (line) => lines.push(line) });
    const id = { harness, model: "labeled-model" };
    const label = { harness, model: "Labeled Model (High)" };
    const ambiguous = { harness, model: "Pro Model" };

    const [control] = await buildProfiles(labeled, harness, { ...noticed, models: [id.model] });
    // A stale file in the id's kept folder: a label build that finds the profile standing leaves it; the rebuild
    // replaces that folder whole, so it goes.
    const stale = join(keptDir(root, id), "evidence", "stale");
    await writeFile(stale, "");
    const [under] = await buildProfiles(labeled, harness, { ...noticed, models: [label.model] });
    const resolution = `${printHarnessRef(harness)} shows labeled-model under the name "Labeled Model (High)", so the model is labeled-model`;

    const stored = { key: id, path: profilePath(root, id), built: true, kept: keptDir(root, id) };
    expect(control).toMatchObject(stored);
    expect(under).toMatchObject({ key: id, path: profilePath(root, id), built: false });
    expect(under.profile).toEqual(await readProfile(root, id));
    expect(existsSync(stale)).toBe(true);
    // The table's resolution is the one line naming the label: nothing ran, so no fence pick beside it.
    expect(lines.filter((line) => line.includes("under the name"))).toEqual([resolution]);

    const [rebuilt] = await buildProfiles(labeled, harness, {
      ...noticed,
      models: [label.model],
      rebuild: true,
    });

    expect(rebuilt).toMatchObject(stored);
    expect(rebuilt.profile).toEqual(await readProfile(root, id));
    expect(rebuilt.profile.model_labels).toEqual(labels);
    // The catalog entry is read under the resolved id, never the label asked.
    const entry = { type: CATALOG_EXEMPLAR, payload: { slug: id.model } };
    expect(rebuilt.profile.exemplars[CATALOG_EXEMPLAR]).toEqual(entry);
    expect(control.profile.exemplars[CATALOG_EXEMPLAR]).toEqual(entry);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(profilePath(root, label))).toBe(false);
    expect(existsSync(keptDir(root, label))).toBe(false);
    // The rebuild reads no table; its own listing resolves the label, once: one line per operation.
    expect(lines.filter((line) => line === resolution)).toHaveLength(2);
    // The refusal keeps its type, so a caller reading it (verify's derived row) tells it from a build that failed:
    // from the stored table ahead of the build, and, under rebuild, from the listing inside the build.
    const ambiguity = `${printHarnessRef(harness)} shows 2 ids under "Pro Model" (pro-model, pro-model-low), and a session records the label alone; ask for one of them with --model`;
    const refusal = buildProfiles(labeled, harness, { ...noticed, models: [ambiguous.model] });
    await expect(refusal).rejects.toBeInstanceOf(AmbiguousLabelError);
    await expect(refusal).rejects.toThrow(ambiguity);
    const inBuild = buildProfiles(labeled, harness, {
      ...noticed,
      models: [ambiguous.model],
      rebuild: true,
    });
    await expect(inBuild).rejects.toBeInstanceOf(AmbiguousLabelError);
    await expect(inBuild).rejects.toThrow(ambiguity);
  },
  3 * BUILD_CAP,
);
