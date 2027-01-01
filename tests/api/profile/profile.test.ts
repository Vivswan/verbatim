// The profile operations through the library: profileBuild's outcome names the version and the path under the cache
// root it wrote, and reports the profile present the second time; profileShow hands back the stored profile of the
// settled version and refuses a version with none by type; profileCheck names the version beside the drift.
import { afterAll, beforeAll, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  MissingProfileError,
  type Notice,
  profileBuild,
  profileCheck,
  profileShow,
  type ResolvedHarness,
  resolveHarness,
} from "../../../src/api/entry/index.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { binaryDir, profilePath } from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { cacheScope } from "../../helpers/profile/cache.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { builtExample, exampleProfile, type SuiteFixture } from "../../helpers/profile/example.ts";
import { freshPool } from "../../helpers/profile/pool.ts";

setDefaultTimeout(STORE_CAP);

const EXAMPLE = { name: "example" };

let fx: SuiteFixture;
let example: ResolvedHarness;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: EXAMPLE });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

// A case that plants or builds takes a private cache through `cacheScope`, the one the operations read until the
// scope ends; the cases that read the shared fixture's profile take none.
test(
  "profileBuild builds once under the cache root, the probe name when no model is named, and reports the profile present after; a named model builds its own profile beside it",
  async () => {
    using cache = cacheScope();
    const harness = { name: "example", version: "1.0.0" };

    const built = await profileBuild({ harness: EXAMPLE });
    const present = await profileBuild({ harness: EXAMPLE });
    const named = await profileBuild({ harness: EXAMPLE, models: ["a-model"] });

    const probeProfile = await readProfile(cache.root, { harness, model: "probe-model" });
    const namedProfile = await readProfile(cache.root, { harness, model: "a-model" });
    expect(built).toEqual([
      {
        key: { harness, model: "probe-model" },
        path: profilePath(cache.root, { harness, model: "probe-model" }),
        built: true,
        fetched: binaryDir(cache.root, harness),
        kept: undefined,
        profile: probeProfile,
        verified: "1.0.0",
      },
    ]);
    expect(probeProfile.derived_exact).toBe(true);
    expect(present).toEqual([
      {
        key: { harness, model: "probe-model" },
        path: profilePath(cache.root, { harness, model: "probe-model" }),
        built: false,
        profile: probeProfile,
        verified: "1.0.0",
      },
    ]);
    expect(named).toEqual([
      {
        key: { harness, model: "a-model" },
        path: profilePath(cache.root, { harness, model: "a-model" }),
        built: true,
        fetched: binaryDir(cache.root, harness),
        kept: undefined,
        profile: namedProfile,
        verified: "1.0.0",
      },
    ]);
    expect((await profileShow({ harness: example, model: "a-model" })).model).toBe("a-model");
  },
  2 * BUILD_CAP,
);

// A provider the plug-in does not declare is refused at the boundary, before any build, under the id as given.
test("profileBuild refuses a provider the plug-in does not declare, by its name and the declared list", async () => {
  using cache = cacheScope();

  await expect(profileBuild({ harness: EXAMPLE, provider: "nobody" })).rejects.toThrow(
    "example declares no provider nobody to build a profile under; it declares example-provider",
  );
  void cache;
});

test("profileShow returns the stored profile of the settled version and refuses one with none by type", async () => {
  const profile = await profileShow({ harness: example });
  const missing = await profileShow({
    harness: { name: "example", version: "4.4.4", binary: undefined },
  }).then(
    () => undefined,
    (error: unknown) => error,
  );

  expect(profile.harness).toEqual({ name: "example", version: "1.0.0" });
  expect(missing).toBeInstanceOf(MissingProfileError);
});

// Both public operations fetch a version not installed before they build (profileBuild at the first build that needs
// it, here a rebuild asked for; the check when it holds the binary, which it says in a notice); a concurrency the
// rule refuses is refused ahead of both, so the plug-in's fetch is never called and nothing is written.
test("profileBuild and profileCheck refuse a concurrency below 1 by name before any binary is fetched", async () => {
  using cache = cacheScope();
  const harness = { name: "example", version: "9.9.3" };
  await writeProfile(cache.root, exampleProfile({ harness }));
  using fetch = spyOn(harnessNamed("example").launch, "fetch");
  const notice = mock<Notice>();

  await expect(profileBuild({ harness, rebuild: true, concurrency: 0, notice })).rejects.toThrow(
    "concurrency must be a whole number of 1 or more, not 0",
  );
  await expect(
    profileCheck({ harness: await resolveHarness({ harness }), concurrency: 0, notice }),
  ).rejects.toThrow("concurrency must be a whole number of 1 or more, not 0");
  expect(fetch).not.toHaveBeenCalled();
  expect(notice).not.toHaveBeenCalled();
});

// The two public operations forward the asked size to the one pool of the fence: the first sizes the none fence's
// pool at nine, past the cap's ceiling, so no host's default gives it; a check asking two for the same fence is
// then refused naming both.
test(
  "profileBuild and profileCheck share the fence's pool: a check asking another size than the build sized it at is refused naming both",
  async () => {
    using cache = cacheScope();
    using pool = freshPool("none");

    const [built] = await profileBuild({ harness: EXAMPLE, fence: "none", concurrency: 9 });

    expect(built.built).toBe(true);
    await expect(profileCheck({ harness: example, fence: "none", concurrency: 2 })).rejects.toThrow(
      "concurrency 2 asked, the none fence's pool holds 9 permits in this process",
    );
    void cache;
    void pool;
  },
  2 * BUILD_CAP,
);

test(
  "profileCheck names the version beside the drift, none right after a build",
  async () => {
    const drift = await profileCheck({ harness: example });

    expect(drift).toMatchObject({
      harness: { name: "example", version: "1.0.0" },
      entries: [],
      report: "",
    });
  },
  BUILD_CAP,
);

// A build asked under a label resolves it through the label table as a read of the store does (`modelUnder` under
// `run`): the plug-in's listing shows the id, the profile is stored and reported under it, the notice says so once,
// and a show asked under either string reads it there. The table is hand-authored on the registry's example for
// the build alone, so the operations reach it the way the CLI does.
test(
  "profileBuild under a label the plug-in's listing shows an id under stores and reports the profile under the id, the notice saying so once, and profileShow asked under the label reads it there",
  async () => {
    using cache = cacheScope();
    const harness = { name: "example", version: "1.0.0" };
    const labels = [{ id: "labeled-model", label: "Labeled Model (High)" }];
    const { launch } = harnessNamed("example");
    const lines: string[] = [];
    launch.modelLabels = async () => labels;
    try {
      const [built] = await profileBuild({
        harness: EXAMPLE,
        models: ["Labeled Model (High)"],
        notice: (line) => lines.push(line),
      });

      expect(built).toMatchObject({ key: { harness, model: "labeled-model" }, built: true });
      expect(built.profile.model_labels).toEqual(labels);
    } finally {
      delete launch.modelLabels;
    }
    // The fence pick notices beside it; the resolution's line is the one naming the label.
    expect(lines.filter((line) => line.includes("under the name"))).toEqual([
      'example@1.0.0 shows labeled-model under the name "Labeled Model (High)", so the model is labeled-model',
    ]);
    const shown = await profileShow({ harness: example, model: "Labeled Model (High)" });
    expect(shown.model).toBe("labeled-model");
    expect(await profileShow({ harness: example, model: "labeled-model" })).toEqual(shown);
    void cache;
  },
  BUILD_CAP,
);
