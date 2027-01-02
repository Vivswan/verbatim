// The fetched-binary cache: a version taken from no binary on PATH is fetched once into the cache's binaries folder, and
// every later build and live run finds it there; a plug-in whose version pins none of what it fetches names the
// digest of what it writes (Launch.fetchDigest), kept in the folder's record, and a folder holding an earlier fetch
// is fetched again. A reader of a complete folder takes no lock; whoever finds none
// takes the folder's lock, a sibling made by mkdir that other processes wait on, and under it repairs, fetches into
// a staging sibling and renames it into place, so a failed fetch leaves nothing and no process publishes over or
// removes another's work; two fetches in one process share one download. A record beside the plug-in's files names
// the binary inside the folder, since the plug-in's own discovery finds a binary on PATH alone.
import { realpathSync, type Stats, statSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Option, Schema } from "effect";
import { writeJson } from "fs-extra/esm";
import pMemoize from "p-memoize";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import {
  type Binary,
  parseHarnessRef,
  printHarnessRef,
} from "../../harnesses/contract/records/records.ts";
import type { HarnessId } from "../../request/records.ts";
import { lockedFolder } from "../../sandbox/process/util.ts";
import { isPresent } from "../../shared/fs.ts";
import { errorCode, isMissing, within } from "../../shared/paths.ts";
import { stagedPath } from "../../shared/temp.ts";
import { binaryDir, type CacheRoot } from "./records.ts";
import { versionsUnder } from "./store.ts";

const RECORD = "binary.json";
// What a read meets where this tool's leavings stand in a record's way: nothing there, a file where a directory
// should be, a directory where a file should be; each a miss, and the folder is replaced.
const NOT_THERE = new Set(["ENOENT", "ENOTDIR", "EISDIR"]);
// The binaries folder comes from the contract's path function, asked for a version that names no folder.
const ANY_VERSION: HarnessId = { name: "any", version: "0" };
// What the record keeps of the binary the folder holds: its path and root relative to the folder's real path, so
// the record survives the rename from the staging sibling, the version the binary reports, and the digest the
// plug-in named for what it fetched, where it names one.
const BinaryRecord = Schema.Struct({
  path: Schema.String,
  version: Schema.String,
  root: Schema.optionalKey(Schema.String),
  digest: Schema.optionalKey(Schema.String),
});
const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(BinaryRecord));

/** A line of progress: a fetch started, a folder repaired. */
type Notice = (line: string) => void;

type BinaryRecord = typeof BinaryRecord.Type;

/** What a folder holds of its version: the binary, and the digest its record names, none where the plug-in named none. */
interface Held {
  readonly binary: Binary;
  readonly digest: string | undefined;
}

// `path` relative to `folder`, both real; a path outside the folder is the plug-in's fault, named.
function under(folder: string, path: string): string {
  if (!within(folder, path)) {
    throw new Error(`the fetched binary at ${path} is not under its folder ${folder}`);
  }

  return relative(folder, path);
}

function isNotThere(error: unknown): boolean {
  const code = errorCode(error);

  return code !== undefined && NOT_THERE.has(code);
}

// What stands at `path`, as the kernel resolves it: its real path and its kind, or nothing where it is not there or
// a file stands in its way. Links resolve first, so a link out of the folder is seen where it points.
function placed(path: string): { readonly real: string; readonly stats: Stats } | undefined {
  try {
    const real = realpathSync(path);

    return { real, stats: statSync(real) };
  } catch (error) {
    if (isNotThere(error)) return undefined;
    throw error;
  }
}

// The binary a record names inside the folder at `real`, or nothing where what the record names is not a file
// inside the folder, or its root not a directory inside it: the record is read back from disk, never trusted.
function binaryOf(real: string, record: BinaryRecord): Binary | undefined {
  const file = placed(join(real, record.path));
  if (file === undefined || !within(real, file.real) || !file.stats.isFile()) return undefined;
  if (record.root === undefined) return { path: file.real, version: record.version };

  const root = placed(join(real, record.root));
  if (root === undefined || !within(real, root.real) || !root.stats.isDirectory()) return undefined;

  return { path: file.real, version: record.version, root: root.real };
}

// Fetch `version` into `into`, the caller's folder, and write the record beside the plug-in's files, `digest` in
// it; a binary of another version is refused by name, since the folder is named by the version and would never
// read back.
async function fetchInto(
  plugin: Plugin,
  version: string,
  into: string,
  digest: string | undefined,
): Promise<BinaryRecord> {
  const binary = await plugin.launch.fetch(version, into);
  if (binary.version !== version) {
    throw new Error(
      `the ${plugin.name} fetch of ${version} returned a binary reporting ${binary.version}`,
    );
  }

  const real = realpathSync(into);
  const record: BinaryRecord = {
    path: under(real, realpathSync(binary.path)),
    version: binary.version,
    ...(binary.root === undefined ? {} : { root: under(real, realpathSync(binary.root)) }),
    ...(digest === undefined ? {} : { digest }),
  };
  await writeJson(join(into, RECORD), record, { spaces: 2 });

  return record;
}

// The binary of `version` the folder holds with the digest its record names, or nothing where the folder, its
// record, or the file the record names is not there, or the record names another version: each a miss, and the
// folder is fetched again. A folder gone between the record's read and its resolution is another process's repair
// under way: a miss too.
async function recorded(folder: string, version: string): Promise<Held | undefined> {
  let text: string;
  try {
    text = await readFile(join(folder, RECORD), "utf8");
  } catch (error) {
    if (isNotThere(error)) return undefined;
    throw error;
  }

  const record = decodeRecord(text);
  if (Option.isNone(record) || record.value.version !== version) return undefined;

  let real: string;
  try {
    real = realpathSync(folder);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }

  const binary = binaryOf(real, record.value);

  return binary === undefined ? undefined : { binary, digest: record.value.digest };
}

// The held binary where its record's digest is the one the fetch writes now; an earlier fetch's is a miss.
function current(held: Held | undefined, digest: string | undefined): Binary | undefined {
  return held !== undefined && held.digest === digest ? held.binary : undefined;
}

// A staging sibling of the folder, registered so it goes on every path: a rename takes it, a dispose removes what is
// still there, a signal's handler removes it.
async function stagingBeside(folder: string, ref: string): Promise<[string, Disposable]> {
  const staging = await mkdtemp(join(dirname(folder), `.${ref}.`));

  return [staging, stagedPath(staging)];
}

// Under the folder's lock: the folder another process published while this one waited is the hit; one in place
// holding no binary of the version, or an earlier fetch of it, has no reader and no publisher, so it goes; the fetch
// lands in a staging sibling renamed into the absent place, and the record written is the answer, never a read of
// the folder after.
async function published(
  plugin: Plugin,
  version: string,
  folder: string,
  ref: string,
  notice: Notice,
  digest: string | undefined,
): Promise<Binary> {
  const held = await recorded(folder, version);
  const placed = current(held, digest);
  if (placed !== undefined) return placed;

  if (isPresent(folder)) {
    notice(
      held === undefined
        ? `${folder} is incomplete; replacing it`
        : `${folder} holds an earlier fetch of ${ref}; replacing it`,
    );
    await rm(folder, { recursive: true, force: true });
  }

  const [staging, staged] = await stagingBeside(folder, ref);
  using _staging = staged;
  notice(`fetching ${ref} into ${folder}`);
  const record = await fetchInto(plugin, version, staging, digest);
  await rename(staging, folder);

  const binary = binaryOf(realpathSync(folder), record);
  if (binary === undefined) throw new Error(`${folder} holds no ${ref} binary after the fetch`);

  return binary;
}

// A complete folder is read without the lock; anything else waits for the lock, a dot-named sibling of the folder,
// and decides again under it. A lock another process holds is said once, so a run that waits says why.
async function fetched(
  plugin: Plugin,
  version: string,
  folder: string,
  notice: Notice,
): Promise<Binary> {
  const digest = await plugin.launch.fetchDigest?.(version);
  const present = current(await recorded(folder, version), digest);
  if (present !== undefined) return present;

  const ref = printHarnessRef({ name: plugin.name, version });
  await mkdir(dirname(folder), { recursive: true });
  await using stack = new AsyncDisposableStack();
  stack.use(
    await lockedFolder(folder, {
      lockfilePath: join(dirname(folder), `.${ref}.lock`),
      held: () => notice(`${folder} is held by another process; waiting for it`),
    }),
  );

  return await published(plugin, version, folder, ref, notice, digest);
}

// One lookup and one download per folder at a time: a call for a folder whose lookup or fetch is running joins it,
// its rejection included; nothing is kept after, the folder on disk being the memory.
const fetchedOnce = pMemoize(fetched, { cache: false, cacheKey: ([, , folder]) => folder });

/**
 * The binary of `version` from the cache's binaries folder, fetched there on the first call that needs it and
 * handed back as it stands after, fetched again where the plug-in's digest of what it fetches moved since;
 * `notice` hears the fetch, and a folder replaced on the way.
 *
 * @throws {Error} the version is not in the reference grammar, or the plug-in's fetch failed; nothing of it is left
 *   under the cache
 */
export async function cachedBinary(
  plugin: Plugin,
  version: string,
  root: CacheRoot,
  notice: Notice,
): Promise<Binary> {
  // The folder is named by the version, so the version is held to the grammar before any path is derived from it.
  const harness = parseHarnessRef(printHarnessRef({ name: plugin.name, version }));

  return fetchedOnce(plugin, version, binaryDir(root, { name: harness.name, version }), notice);
}

/** The versions of one harness the cache holds a fetched binary for, sorted by version (versionsUnder's order); a folder holding no binary of its version is not one. */
export async function fetchedBinaries(root: CacheRoot, name: string): Promise<HarnessId[]> {
  const complete: HarnessId[] = [];
  for (const harness of await versionsUnder(dirname(binaryDir(root, ANY_VERSION)), name)) {
    if ((await recorded(binaryDir(root, harness), harness.version)) !== undefined) {
      complete.push(harness);
    }
  }

  return complete;
}
