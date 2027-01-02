// The fetched-binary cache is what spares a second download: a version fetched twice, a failed fetch leaving a
// half-written folder that a later run would take for the binary, a folder of another version handed back, two
// fetches of one version running at once in one process or in two, a reader of a complete folder held up by a
// fetch, a cache this process cannot write waited on instead of refused, or a staging sibling left behind would each
// go unseen by the profile build and the live run, which only ask for the binary. So would a folder fetched before
// the program it holds changed, since the example's version pins none of what its fetch writes.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempDisposableSync, realpathSync, symlinkSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { readJson, writeJson } from "fs-extra/esm";
import { lock } from "proper-lockfile";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { cachedBinary, fetchedBinaries } from "../../../src/profile/store/binaries.ts";
import { binaryDir, type CacheRoot, cacheRoot } from "../../../src/profile/store/records.ts";
import { runCollected } from "../../../src/sandbox/process/util.ts";
import { CHILD_CAP, STORE_CAP } from "../../helpers/host/constants.ts";

const CHILD = resolve(import.meta.dir, "binaries_child.ts");
// How long the two calls of the concurrency case stay in flight together, far under any cap.
const IN_FLIGHT_MS = 50;
// The record the cache writes beside the fetched files.
const RECORD = "binary.json";
// What the replacing line says of the folder: one holding no binary of the version, or one holding an earlier fetch.
const INCOMPLETE = "is incomplete; replacing it";
const EARLIER = "holds an earlier fetch of example@9.9.5; replacing it";
const READ_ONLY = 0o555;
const WRITABLE = 0o755;
// Every case fetches the example at least once, and a fetch from a checkout bundles the script, so the file runs
// under the store cap.
setDefaultTimeout(STORE_CAP);

/** The example with its fetch counted, each version asked for in order, and held for `holdMs` once it has written. */
function counting(fetched: string[], holdMs = 0): Harness {
  return {
    ...example,
    launch: {
      ...example.launch,
      fetch: async (version, into) => {
        fetched.push(version);
        const binary = await example.launch.fetch(version, into);
        await Bun.sleep(holdMs);

        return binary;
      },
    },
  };
}

function scratchRoot(scratch: string): CacheRoot {
  return cacheRoot({ XDG_CACHE_HOME: scratch });
}

/** The folder's record as written. */
function recordOf(folder: string): Promise<Record<string, string>> {
  return readJson(join(folder, RECORD));
}

/** The folder's record rewritten with `fields` laid over it, a field set undefined gone from it: a planted record the cache must not trust. */
async function recordWith(
  folder: string,
  fields: Record<string, string | undefined>,
): Promise<void> {
  await writeJson(join(folder, RECORD), { ...(await recordOf(folder)), ...fields });
}

/** The binary the folder of `version` holds, as the cache hands it back: a real path inside the folder, the version. */
function expectInFolder(binary: Binary, root: CacheRoot, version: string): void {
  const folder = binaryDir(root, { name: "example", version });
  expect(dirname(binary.path)).toBe(realpathSync(folder));
  expect(binary.version).toBe(version);
  expect(existsSync(binary.path)).toBe(true);
}

test("a version that is not installed is fetched once into binaries/<harness>@<version>/, with a line saying so, and the next call hands the same binary back without a fetch, a line, or the folder's lock", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const fetched: string[] = [];
  const notices: string[] = [];
  const hear = (line: string): void => {
    notices.push(line);
  };
  const folder = binaryDir(root, { name: "example", version: "9.9.3" });

  const first = await cachedBinary(counting(fetched), "9.9.3", root, hear);
  // The folder's lock held by someone else: a reader of a complete folder never waits on it.
  const release = await lock(folder, {
    realpath: false,
    lockfilePath: join(dirname(folder), ".example@9.9.3.lock"),
  });
  const second = await cachedBinary(counting(fetched), "9.9.3", root, hear);
  await release();

  expect(fetched).toEqual(["9.9.3"]);
  expect(second).toEqual(first);
  expectInFolder(first, root, "9.9.3");
  expect(notices).toEqual([`fetching example@9.9.3 into ${folder}`]);
  // The staging sibling went with the rename and the lock with its release: the folder is the one entry.
  expect(await readdir(dirname(folder))).toEqual(["example@9.9.3"]);
  // The record's digest covers the launcher's text and the program's bytes, so a changed program moves it.
  const files = await readdir(folder);
  const program = files.find((name) => name !== RECORD && name !== basename(first.path));
  if (program === undefined)
    throw new Error(`no program beside the launcher in ${files.join(", ")}`);
  const hash = createHash("sha256");
  for (const part of [await readFile(first.path), await readFile(join(folder, program))]) {
    hash.update(`${part.length}\n`);
    hash.update(part);
  }
  expect((await recordOf(folder)).digest).toBe(`sha256:${hash.digest("hex")}`);
});

// A version that pins what its fetch writes (a registry's tarball) names no digest: its record keeps none, and the
// folder reads back as current with none expected.
test("a plug-in naming no fetch digest is fetched once, its record keeping no digest, and the next call hands the binary back without a fetch", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const fetched: string[] = [];
  const counted = counting(fetched);
  const pinned: Harness = { ...counted, launch: { ...counted.launch, fetchDigest: undefined } };
  const folder = binaryDir(root, { name: "example", version: "9.9.3" });

  const first = await cachedBinary(pinned, "9.9.3", root, () => {});
  const second = await cachedBinary(pinned, "9.9.3", root, () => {});

  expect(fetched).toEqual(["9.9.3"]);
  expect(second).toEqual(first);
  expect((await recordOf(folder)).digest).toBeUndefined();
});

test("a fetch that fails leaves nothing under binaries/, not its staging sibling or its lock, rejects with the fetch's own message, and the next call fetches", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const folder = binaryDir(root, { name: "example", version: "9.9.4" });
  const offline: Harness = {
    ...example,
    launch: {
      ...example.launch,
      fetch: async (_version, into) => {
        await writeFile(join(into, "half-written"), "");
        throw new Error("the registry is unreachable");
      },
    },
  };
  const fetched: string[] = [];

  await expect(cachedBinary(offline, "9.9.4", root, () => {})).rejects.toThrow(
    new Error("the registry is unreachable"),
  );
  expect(await readdir(dirname(folder))).toEqual([]);

  const binary = await cachedBinary(counting(fetched), "9.9.4", root, () => {});
  expect(fetched).toEqual(["9.9.4"]);
  expectInFolder(binary, root, "9.9.4");
});

test("two calls for one version in flight at once share one fetch and hand back one binary; a call for another version fetches its own", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const fetched: string[] = [];
  const plugin = counting(fetched, IN_FLIGHT_MS);

  const [first, second, other] = await Promise.all([
    cachedBinary(plugin, "9.9.3", root, () => {}),
    cachedBinary(plugin, "9.9.3", root, () => {}),
    cachedBinary(plugin, "9.9.4", root, () => {}),
  ]);

  expect(fetched.toSorted()).toEqual(["9.9.3", "9.9.4"]);
  expect(second).toEqual(first);
  expectInFolder(first, root, "9.9.3");
  expectInFolder(other, root, "9.9.4");
});

// The folder is this tool's own output, so one holding no binary of the version asked for, or an earlier fetch of
// it, is replaced, with a line saying which, never handed back as the binary; one holding no binary is no fetched
// version of the listing, where an earlier fetch still is (the listing reads versions, the lookup the digest too).
test.each([
  [
    "a folder without a record",
    async (folder: string): Promise<void> => {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names a binary that is not there",
    async (folder: string, root: CacheRoot): Promise<void> => {
      const binary = await cachedBinary(example, "9.9.5", root, () => {});
      expect(dirname(binary.path)).toBe(realpathSync(folder));
      await rm(binary.path);
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names another version",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.4", root, () => {});
      await rename(binaryDir(root, { name: "example", version: "9.9.4" }), folder);
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names a path outside the folder",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      // A file the path reaches outside the folder, so a read that trusted the record would hand it back.
      await recordWith(folder, { path: "../stray" });
      await writeFile(join(dirname(folder), "stray"), "");
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names a root that is not there",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { root: "missing" });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names the folder above as its root",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { root: ".." });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names a file as its root",
    async (folder: string, root: CacheRoot): Promise<void> => {
      const binary = await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { root: basename(binary.path) });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record's path runs through a file",
    async (folder: string, root: CacheRoot): Promise<void> => {
      const binary = await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { path: `${basename(binary.path)}/child` });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record's root runs through a file",
    async (folder: string, root: CacheRoot): Promise<void> => {
      const binary = await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { root: `${basename(binary.path)}/child` });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record names a link that points out of the folder",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      await writeFile(join(dirname(folder), "outside"), "");
      symlinkSync(join(dirname(folder), "outside"), join(folder, "link"));
      await recordWith(folder, { path: "link" });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a file in the folder's place",
    async (folder: string): Promise<void> => {
      await mkdir(dirname(folder), { recursive: true });
      await writeFile(folder, "");
    },
    INCOMPLETE,
  ],
  [
    "a directory in the record's place",
    async (folder: string): Promise<void> => {
      await mkdir(join(folder, RECORD), { recursive: true });
      await writeFile(join(folder, "stray"), "");
    },
    INCOMPLETE,
  ],
  [
    "a folder whose record keeps no digest, fetched before the launch named one",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { digest: undefined });
      await writeFile(join(folder, "stray"), "");
    },
    EARLIER,
  ],
  [
    "a folder whose record names another digest, the program changed since",
    async (folder: string, root: CacheRoot): Promise<void> => {
      await cachedBinary(example, "9.9.5", root, () => {});
      await recordWith(folder, { digest: "sha256:0" });
      await writeFile(join(folder, "stray"), "");
    },
    EARLIER,
  ],
])(
  "%s under binaries/ is replaced with a line saying so, and only an earlier fetch is listed before",
  async (_name, plant, line) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
    const root = scratchRoot(scratch.path);
    const folder = binaryDir(root, { name: "example", version: "9.9.5" });
    await plant(folder, root);
    const fetched: string[] = [];
    const notices: string[] = [];

    const before = await fetchedBinaries(root, "example");
    const binary = await cachedBinary(counting(fetched), "9.9.5", root, (line) => {
      notices.push(line);
    });

    expect(before).toEqual(line === EARLIER ? [{ name: "example", version: "9.9.5" }] : []);
    expect(fetched).toEqual(["9.9.5"]);
    expectInFolder(binary, root, "9.9.5");
    expect(existsSync(join(folder, "stray"))).toBe(false);
    expect(notices).toEqual([`${folder} ${line}`, `fetching example@9.9.5 into ${folder}`]);
    expect(await fetchedBinaries(root, "example")).toEqual([{ name: "example", version: "9.9.5" }]);
  },
);

// The folder is named by the version asked for, so a plug-in handing back another version would publish a folder
// that never reads back: it is refused by name before anything is written, and nothing stays under binaries/.
test("a fetch that hands back a binary of another version is refused naming both versions, and leaves nothing under binaries/", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const folder = binaryDir(root, { name: "example", version: "9.9.9" });
  const mislabelled: Harness = {
    ...example,
    launch: {
      ...example.launch,
      fetch: async (version, into) => ({
        ...(await example.launch.fetch(version, into)),
        version: "0.0.0",
      }),
    },
  };

  await expect(cachedBinary(mislabelled, "9.9.9", root, () => {})).rejects.toThrow(
    "the example fetch of 9.9.9 returned a binary reporting 0.0.0",
  );
  expect(await readdir(dirname(folder))).toEqual([]);
});

test("a version outside the reference grammar is refused before any folder is derived from it: the valid version's folder it would spell stands", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
  const root = scratchRoot(scratch.path);
  const fetched: string[] = [];
  const binary = await cachedBinary(counting(fetched), "9.9.3", root, () => {});

  await expect(cachedBinary(counting(fetched), "9.9.3/", root, () => {})).rejects.toThrow(
    "malformed harness reference",
  );

  expect(fetched).toEqual(["9.9.3"]);
  expect(await cachedBinary(counting(fetched), "9.9.3", root, () => {})).toEqual(binary);
  expect(fetched).toEqual(["9.9.3"]);
});

// Two processes ask for one version while the folder holds a record whose binary is gone: the second, started as
// the first decides to replace the folder, reads the folder's absence or its vanishing as a miss and comes to the
// lock while the first holds it; the first publishes only once the second says the lock is held, so the second
// takes the lock on a retry, finds the published folder, and hands back that binary; it may fetch nothing itself,
// and only the folder stands when both are done. A second process that ends before the lock reports its own error.
test(
  "a second process asking during this process's repair and fetch waits on the folder's lock, says so, and hands back the published binary, fetching nothing itself",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
    const root = scratchRoot(scratch.path);
    const folder = binaryDir(root, { name: "example", version: "9.9.7" });
    const planted = await cachedBinary(example, "9.9.7", root, () => {});
    await rm(planted.path);
    const heldSeen = join(scratch.path, "held-seen");
    const fetched: string[] = [];
    let second: ReturnType<typeof runCollected> | undefined;
    let ended = false;
    const starting = (line: string): void => {
      if (!line.includes("is incomplete")) return;
      second = runCollected(["bun", CHILD, scratch.path, "9.9.7", heldSeen], {
        cwd: scratch.path,
        env: process.env,
      });
      second.then(() => {
        ended = true;
      });
    };
    const publishing: Harness = {
      ...example,
      launch: {
        ...example.launch,
        fetch: async (version, into) => {
          fetched.push(version);
          const binary = await example.launch.fetch(version, into);
          await expect.poll(() => existsSync(heldSeen) || ended, { timeout: CHILD_CAP }).toBe(true);
          if (!existsSync(heldSeen)) {
            throw new Error(`the second process ended before the lock: ${(await second)?.stderr}`);
          }

          return binary;
        },
      },
    };

    const binary = await cachedBinary(publishing, "9.9.7", root, starting);
    if (second === undefined) throw new Error("the repair's line never came");
    const said = await second;

    expect(said.code, said.stderr).toBe(0);
    expect(said.stderr).toBe(`${folder} is held by another process; waiting for it\n`);
    expect(JSON.parse(said.stdout)).toEqual(binary);
    expect(fetched).toEqual(["9.9.7"]);
    expectInFolder(binary, root, "9.9.7");
    expect(await readdir(dirname(folder))).toEqual(["example@9.9.7"]);
  },
  CHILD_CAP,
);

// The lock is waited on only while another process holds it; a cache this process cannot write refuses with the
// file system's own error at once, where a wait on every failure would hang before the fetch announces itself.
test.skipIf(process.getuid?.() === 0)(
  "a binaries folder this process cannot write refuses the fetch at once with the file system's error, never a wait on the lock",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-binaries-"));
    const root = scratchRoot(scratch.path);
    const binaries = dirname(binaryDir(root, { name: "example", version: "9.9.8" }));
    await mkdir(binaries, { recursive: true });
    chmodSync(binaries, READ_ONLY);
    try {
      await expect(cachedBinary(example, "9.9.8", root, () => {})).rejects.toThrow(/EACCES/);
    } finally {
      chmodSync(binaries, WRITABLE);
    }
  },
);
