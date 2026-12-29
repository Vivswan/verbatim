// prefetch owns the only path that writes a profile and the only path that fetches a binary: a profile not written,
// a fetched binary left on disk, a kept binary or kept evidence missing, or a rebuild that reused the old profile
// would each go unseen by the commands that read the cache.
import { expect, test } from "bun:test";
import { existsSync, mkdtempDisposableSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { EXAMPLE_PROMPT } from "../../../src/harnesses/example/harness/records.ts";
import { type PrefetchOptions, prefetch } from "../../../src/profile/build/prefetch.ts";
import {
  type CacheRoot,
  cacheRoot,
  keptDir,
  profilePath,
} from "../../../src/profile/store/records.ts";
import { readProfile, writeProfile } from "../../../src/profile/store/store.ts";
import { BUILD_CAP } from "../../helpers/constants.ts";
import { exampleProfile } from "../../helpers/profiles.ts";

function options(root: CacheRoot, overrides: Partial<PrefetchOptions> = {}): PrefetchOptions {
  return {
    root,
    keep: false,
    rebuild: false,
    fence: "auto",
    notice: () => {},
    env: process.env,
    ...overrides,
  };
}

test.concurrent(
  "a stored profile stands until --rebuild, which replaces it with a fresh build",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
    const installed = await example.launch.binary();
    if (installed === undefined) throw new Error("the example binary is not installed");
    const harness = { name: "example", version: installed.version };
    const seeded = exampleProfile({ harness });
    await writeProfile(root, seeded);

    const kept = await prefetch(example, { name: "example" }, options(root));
    const stillSeeded = await readProfile(root, harness);
    const rebuilt = await prefetch(example, { name: "example" }, options(root, { rebuild: true }));
    const fresh = await readProfile(root, harness);

    expect(kept).toMatchObject({ built: false, fetched: false, kept: undefined });
    expect(kept.path).toBe(profilePath(root, harness));
    expect(stillSeeded.prompt.text).toBe(seeded.prompt.text);
    expect(rebuilt.built).toBe(true);
    expect(fresh.prompt.text).toBe(EXAMPLE_PROMPT);
  },
  BUILD_CAP,
);

test.concurrent(
  "a version that is not installed is fetched for the build and removed once the profile exists",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });

    const outcome = await prefetch(example, { name: "example", version: "9.9.9" }, options(root));
    const profile = await readProfile(root, { name: "example", version: "9.9.9" });

    expect(outcome).toMatchObject({ built: true, fetched: true, kept: undefined });
    expect(existsSync(profile.binary)).toBe(false);
    expect(existsSync(keptDir(root, outcome.harness))).toBe(false);
  },
  BUILD_CAP,
);

test.concurrent(
  "--keep leaves the fetched binary and the probe's evidence under the kept folder, replaced whole each time",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });

    const outcome = await prefetch(
      example,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );
    const kept = keptDir(root, outcome.harness);
    await writeFile(join(kept, "evidence", "stale"), "");
    const again = await prefetch(
      example,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );

    expect(again).toMatchObject({ built: true, fetched: true, kept });
    expect(existsSync(join(kept, "evidence", "stale"))).toBe(false);

    expect(outcome.kept).toBe(kept);
    expect((await readdir(join(kept, "binary"))).length).toBeGreaterThan(0);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
    expect(
      existsSync(
        join(kept, "evidence", "run-1", example.probe[0]?.name ?? "", "1-user", "requests.jsonl"),
      ),
    ).toBe(true);
  },
  2 * BUILD_CAP,
);

test.concurrent(
  "--keep on the installed version builds and keeps the evidence, with the binary left where it is",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
    const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });

    const outcome = await prefetch(example, { name: "example" }, options(root, { keep: true }));
    const kept = keptDir(root, outcome.harness);

    expect(outcome).toMatchObject({ built: true, fetched: false, kept });
    expect(existsSync(join(kept, "binary"))).toBe(false);
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
  },
  BUILD_CAP,
);

test("a reference with no version and no installed binary is refused naming the version form", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-prefetch-"));
  const root = cacheRoot({ XDG_CACHE_HOME: scratch.path });
  const uninstalled = { ...example, launch: { ...example.launch, binary: async () => undefined } };

  await expect(prefetch(uninstalled, { name: "example" }, options(root))).rejects.toThrow(
    "no installed example binary; name a version as example@<version>",
  );
});
