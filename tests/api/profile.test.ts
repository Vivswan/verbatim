// The profile operations through the library: prefetch's outcome names the version and the path under the cache
// root it wrote, and reports the profile present the second time; profileShow hands back the stored profile of the
// settled version and refuses a version with none by type; profileCheck names the version beside the drift.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MissingProfileError,
  prefetch,
  profileCheck,
  profileShow,
  type ResolvedHarness,
  resolveHarness,
} from "../../src/api/index.ts";
import { cacheRoot } from "../../src/profile/store/records.ts";
import { readProfile } from "../../src/profile/store/store.ts";
import { BUILD_CAP } from "../helpers/profile/constants.ts";
import { builtExample, type SuiteFixture } from "../helpers/profile/example.ts";

const EXAMPLE = { name: "example" };

let fx: SuiteFixture;
let example: ResolvedHarness;
let cache: string;
let previousCache: string | undefined;

beforeAll(async () => {
  fx = await builtExample();
  example = await resolveHarness({ harness: EXAMPLE });
}, BUILD_CAP);

afterAll(async () => {
  await fx[Symbol.asyncDispose]();
});

// A private cache for the prefetch test, pointed at through the one variable the operations read.
beforeEach(async () => {
  cache = await mkdtemp(join(tmpdir(), "verbatim-api-profile-"));
  previousCache = process.env.XDG_CACHE_HOME;
});

afterEach(async () => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  await rm(cache, { recursive: true, force: true });
});

test(
  "prefetch builds once under the cache root, the probe name when no model is named, and reports the profile present after; a named model builds its own profile beside it",
  async () => {
    process.env.XDG_CACHE_HOME = cache;

    const built = await prefetch({ harness: EXAMPLE });
    const present = await prefetch({ harness: EXAMPLE });
    const named = await prefetch({ harness: EXAMPLE, models: ["a-model"] });

    const root = cacheRoot(process.env);
    const harness = { name: "example", version: "1.0.0" };
    const probeProfile = await readProfile(root, { harness, model: "probe-model" });
    const namedProfile = await readProfile(root, { harness, model: "a-model" });
    expect(built).toEqual([
      {
        key: { harness, model: "probe-model" },
        path: join(cache, "verbatim", "profiles", "example@1.0.0", "probe-model.json"),
        built: true,
        fetched: undefined,
        kept: undefined,
        profile: probeProfile,
        verified: "1.0.0",
      },
    ]);
    expect(probeProfile.derived_exact).toBe(true);
    expect(present).toEqual([
      {
        key: { harness, model: "probe-model" },
        path: join(cache, "verbatim", "profiles", "example@1.0.0", "probe-model.json"),
        built: false,
        profile: probeProfile,
        verified: "1.0.0",
      },
    ]);
    expect(named).toEqual([
      {
        key: { harness, model: "a-model" },
        path: join(cache, "verbatim", "profiles", "example@1.0.0", "a-model.json"),
        built: true,
        fetched: undefined,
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
test("prefetch refuses a provider the plug-in does not declare, by its name and the declared list", async () => {
  process.env.XDG_CACHE_HOME = cache;

  await expect(prefetch({ harness: EXAMPLE, provider: "nobody" })).rejects.toThrow(
    "example declares no provider nobody to build a profile under; it declares example-provider",
  );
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
