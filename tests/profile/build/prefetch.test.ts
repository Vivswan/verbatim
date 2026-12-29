// prefetch owns the only path that writes a profile and the only path that fetches a binary: a profile not written,
// a fetched binary left on disk, a kept binary or kept evidence missing, or a rebuild that reused the old profile
// would each go unseen by the commands that read the cache.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempDisposableSync, readlinkSync, symlinkSync } from "node:fs";
import { readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/records.ts";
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
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";

// The name a linking plug-in gives the relative link beside its launcher.
const LINK = "link";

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

test.concurrent("latest is settled through the plug-in into a version before the cache is read or anything is fetched, and the profile is named by that version", async () => {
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

  const outcome = await prefetch(plugin, { name: "example", version: "latest" }, options(root));

  expect(outcome).toMatchObject({ harness, built: false, fetched: true, kept: undefined });
  expect(outcome.path).toBe(profilePath(root, harness));
  expect(fetched).toEqual([harness.version]);
});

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

    const outcome = await prefetch(
      linking,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );
    const kept = keptDir(root, outcome.harness);
    expect(outcome).toMatchObject({ built: true, fetched: true, kept });
    expect((await readdir(join(kept, "evidence"))).sort()).toEqual(["run-1", "run-2"]);
    expect(
      existsSync(
        join(kept, "evidence", "run-1", example.probe[0]?.name ?? "", "1-user", "requests.jsonl"),
      ),
    ).toBe(true);
    // The link is copied as the relative path it was, so it resolves inside the kept folder once the fetched
    // directory is gone; one resolved against that directory would dangle.
    expect(readlinkSync(join(kept, "binary", LINK))).toBe(launcher);
    expect(existsSync(join(kept, "binary", LINK))).toBe(true);

    await writeFile(join(kept, "evidence", "stale"), "");
    const again = await prefetch(
      linking,
      { name: "example", version: "9.9.8" },
      options(root, { keep: true }),
    );
    expect(again).toMatchObject({ built: true, fetched: true, kept });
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
      const fromKept = await prefetch(
        onPath,
        { name: "example", version: "9.9.8" },
        options(root, { keep: true }),
      );
      expect(fromKept).toMatchObject({ built: true, fetched: false, kept });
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

    const first = await prefetch(example, { name: "example" }, options(root, { keep: true }));
    expect(first).toMatchObject({ built: true, fetched: false });
    expect(existsSync(join(keptDir(root, first.harness), "binary"))).toBe(false);

    // An earlier build's kept binary folder, which the installed binary is not under: it goes with the rest.
    const earlier = join(keptDir(root, first.harness), "binary");
    mkdirSync(earlier, { recursive: true });
    await writeFile(join(earlier, "stale"), "");

    const outcome = await prefetch(example, { name: "example" }, options(root, { keep: true }));
    const kept = keptDir(root, outcome.harness);

    expect(outcome).toMatchObject({ built: true, fetched: false, kept });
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
    "no installed example binary; name a version as example@<version>",
  );
});
