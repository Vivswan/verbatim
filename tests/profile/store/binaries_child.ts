// A second process asking the same cache for one version, for the cross-process test: it writes the marker file
// when the cache says the folder's lock is held, so the first process knows it waits on the lock, echoes every line
// the cache says on stderr, and refuses to fetch anything itself, so a binary it prints is one another process
// published. Arguments: the XDG cache home, the version, the marker.
import { writeFileSync } from "node:fs";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { cachedBinary } from "../../../src/profile/store/binaries.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";

const [xdgCacheHome, version, marker] = process.argv.slice(2);
if (xdgCacheHome === undefined || version === undefined || marker === undefined) {
  throw new Error("usage: binaries_child.ts <XDG_CACHE_HOME> <version> <marker file>");
}

const waiting: Harness = {
  ...example,
  launch: {
    ...example.launch,
    fetch: async () => {
      throw new Error("the second process fetched for itself");
    },
  },
};

const binary = await cachedBinary(
  waiting,
  version,
  cacheRoot({ XDG_CACHE_HOME: xdgCacheHome }),
  (line) => {
    process.stderr.write(`${line}\n`);
    if (line.includes("is held by another process")) writeFileSync(marker, "");
  },
);
process.stdout.write(`${JSON.stringify(binary)}\n`);
