// How git lays a repository's files, as the readers reach them (path.c, read-cache.c): which of a linked worktree's
// files are its own and which the repository's common directory holds, so the library, which reads one git
// directory, reads a worktree as git does; and the index file's entries through the library's own index manager,
// whose stages and flags the status matrix does not tell (an unmerged path reads there as a content change, an
// executable bit or an intent-to-add as nothing); an index extension the library passes over and git requires a
// reader to understand (a lower-case signature: the split index's `link`, the sparse index's `sdir`) is refused.

import { randomBytes } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import * as promises from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { GitIndexManager } from "isomorphic-git/managers";
import { FileSystem } from "isomorphic-git/models";
import { errorCode } from "../shared/fs.ts";
import { PER_WORKTREE_REF_PREFIXES, type Repository, SHA1_FORMAT } from "./repository.ts";

// The files git keeps per worktree (common_list in path.c): HEAD, the index and its shared parts, HEAD's log, the
// worktree's own configuration, the per-worktree ref namespaces, and the pseudo-refs; everything else is the
// common directory's.
const OWN_FILES = new Set(["HEAD", "index", "config.worktree", "logs/HEAD"]);
const OWN_PREFIXES = [...PER_WORKTREE_REF_PREFIXES, "sharedindex."];
const PSEUDO_REF = /^[A-Z_]+_HEAD$/;
const INDEX_FILE = "index";
const PACK_DIR = join("objects", "pack");
const PACK_SUFFIX = ".pack";
const PACK_INDEX_SUFFIX = ".idx";
// A pack index's version-2 header: the signature and the version (pack-format); version 1 has neither.
const PACK_INDEX_SIGNATURE = 0xff744f63;
const PACK_INDEX_VERSION = 2;
const PACK_INDEX_HEADER = 8;
// The index file's layout (gitformat-index): a twelve-byte header (signature, version, entry count), entries of
// sixty-two fixed bytes (two more where the extended flag is set) and a NUL-ended name, each padded with NULs to a
// multiple of eight, then extensions of a four-byte signature and a four-byte big-endian size, then the checksum.
const INDEX_HEADER = 12;
const INDEX_VERSION_OFFSET = 4;
const INDEX_COUNT_OFFSET = 8;
const ENTRY_FIXED = 62;
const ENTRY_FLAGS_OFFSET = 60;
const EXTENDED_FLAG = 0x4000;
const NAME_LENGTH_MASK = 0xfff;
const ENTRY_ALIGNMENT = 8;
const EXTENSION_HEADER = 8;
const SIGNATURE_LENGTH = 4;
const CHECKSUM_LENGTH = 20;
// index.skipHash writes the checksum as zeros, which the library refuses as a corrupt file.
const ZERO_CHECKSUM = Buffer.alloc(CHECKSUM_LENGTH);
const SCANNED_VERSIONS = new Set([2, 3]);
// An extension git requires a reader to understand opens with a lower-case letter; one it may skip, an upper-case.
const REQUIRED_SIGNATURE = /^[a-z]/;

/**
 * One entry of the index: its path, its mode as git stores it, the object it names, its merge stage (0 outside a
 * merge), and the flags that keep git from comparing the work tree (assume-unchanged, skip-worktree) or make the
 * entry a promise of an addition (intent-to-add).
 */
export interface IndexEntry {
  readonly path: string;
  readonly mode: number;
  readonly oid: string;
  readonly stage: number;
  readonly assumeValid: boolean;
  readonly skipWorktree: boolean;
  readonly intentToAdd: boolean;
  /** The stat data git recorded for the entry, which its work tree compare trusts before any content read. */
  readonly stat: IndexStat;
}

/** The stat fields the index records of an entry (cache_entry's stat_data), each as git stores it, in whole seconds. */
export interface IndexStat {
  readonly ctimeSeconds: number;
  readonly mtimeSeconds: number;
  readonly ino: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
}

/**
 * Whether git's pack reader keeps one entry of the pack directory (packfile.c): a regular file, and for an index
 * one whose pack stands beside it as a regular file.
 */
export function packEntryKept(directory: string, name: string, names: readonly unknown[]): boolean {
  if (!isRegularFile(join(directory, name))) return false;
  if (!name.endsWith(PACK_INDEX_SUFFIX)) return true;

  const pack = `${name.slice(0, -PACK_INDEX_SUFFIX.length)}${PACK_SUFFIX}`;

  return names.includes(pack) && isRegularFile(join(directory, pack));
}

function isRegularFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The repository's object store is one this reader does not read: its object format, its index, or one of its pack indexes. */
export class ObjectStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ObjectStoreError";
  }
}

/** An index entry as the library's manager hands it. */
interface ManagedEntry {
  readonly path: string;
  readonly mode: number;
  readonly oid: string;
  readonly ctimeSeconds: number;
  readonly mtimeSeconds: number;
  readonly ino: number;
  readonly uid: number;
  readonly gid: number;
  readonly size: number;
  readonly flags: {
    readonly stage: number;
    readonly assumeValid: boolean;
    readonly skipWorktree?: boolean;
    readonly intentToAdd?: boolean;
  };
}

// Whether `path` stands in the repository's own or common git directory, or is one of them.
function underGitDirectory(repository: Repository, path: string): boolean {
  return [repository.own, repository.common].some(
    (directory) => path === directory || path.startsWith(`${directory}${sep}`),
  );
}

// What the library reads for a work tree file the reader may not read: bytes no blob of the index holds (a
// comment line with a random tail, which an ignore file parses as nothing), so the file hashes as changed, as
// git's own open fails and reads it (ce_compare_data); a stat git trusts still reads it as unchanged.
function unreadableStandIn(path: string): Buffer {
  return Buffer.from(`# ${path} may not be read ${randomBytes(16).toString("hex")}\n`);
}

// The path a reading under the worktree's own git directory reaches: a per-worktree file where it stands, the
// common directory's file for the rest; a path outside the own directory as given.
function placed(repository: Repository, path: string): string {
  if (repository.own === repository.common) return path;

  const under = relative(repository.own, path);
  if (under === "" || under.startsWith("..") || under.startsWith(sep)) return path;

  const name = under.split(sep).join("/");
  const own =
    OWN_FILES.has(name) ||
    OWN_PREFIXES.some((prefix) => name.startsWith(prefix)) ||
    PSEUDO_REF.test(name);

  return own ? path : `${repository.common}${sep}${under}`;
}

// `fn` with its path argument at `index` placed by `place` where it is a string, every other argument as given.
function rewriting<F extends (...args: never[]) => unknown>(
  fn: F,
  place: (path: string) => string,
  index = 0,
): F {
  const wrapped = (...args: unknown[]): unknown => {
    const placedArgs = [...args];
    const path = placedArgs[index];
    if (typeof path === "string") placedArgs[index] = place(path);

    return (fn as unknown as (...inner: unknown[]) => unknown)(...placedArgs);
  };

  return wrapped as unknown as F;
}

/**
 * The file system the library reads `repository` through, its git directory the worktree's own: a path under it
 * reaches the common directory where git keeps the file there (the objects, the refs, the packed refs, the
 * exclude file), so a linked worktree reads as the main checkout does.
 */
export function repositoryFs(repository: Repository): { readonly promises: typeof promises } {
  const place = (path: string): string => placed(repository, path);
  // The pack directory's listing as git takes it: an index with no regular pack beside it, or an entry that is
  // no regular file (a pipe, which the library's read would block on), is left out (packfile.c). A work tree
  // directory that may not be listed git warns it could not open and passes over (the library stops on it).
  const readFile = (async (path: string, options?: unknown) => {
    try {
      return await promises.readFile(place(path), options as never);
    } catch (error) {
      if (underGitDirectory(repository, path) || errorCode(error) !== "EACCES") throw error;

      return unreadableStandIn(path);
    }
  }) as unknown as typeof promises.readFile;
  const readdir = (async (path: string, options?: unknown) => {
    let names: unknown;
    try {
      names = await promises.readdir(place(path), options as never);
    } catch (error) {
      if (!underGitDirectory(repository, path) && errorCode(error) === "EACCES") return [];
      throw error;
    }
    if (!Array.isArray(names) || !underGitDirectory(repository, path) || !path.endsWith(PACK_DIR)) {
      return names;
    }

    return names.filter(
      (name) => typeof name === "string" && packEntryKept(place(path), name, names),
    );
  }) as unknown as typeof promises.readdir;

  return {
    promises: {
      ...promises,
      readFile,
      writeFile: rewriting(promises.writeFile, place),
      unlink: rewriting(promises.unlink, place),
      readdir,
      mkdir: rewriting(promises.mkdir, place),
      rmdir: rewriting(promises.rmdir, place),
      stat: rewriting(promises.stat, place),
      lstat: rewriting(promises.lstat, place),
      readlink: rewriting(promises.readlink, place),
      symlink: rewriting(promises.symlink, place, 1),
      chmod: rewriting(promises.chmod, place),
    },
  };
}

/**
 * Refuses an object format the library does not read: its object store reads sha1 ids alone, so a sha256
 * repository's 64-hex ids, read to their first 40, are objects it never finds.
 *
 * @throws {ObjectStoreError} the repository's object format is not sha1
 */
export function refuseUnreadObjectFormat(repository: Repository): void {
  if (repository.objectFormat !== SHA1_FORMAT) {
    throw new ObjectStoreError(
      "the repository's object format is not sha1, which the reader does not read",
    );
  }
}

/**
 * Refuses a pack index the library does not read: one without the version-2 header (`pack.indexVersion 1`), which
 * the library's reader would dereference as a crash, in either reading.
 *
 * @throws {ObjectStoreError} a pack index git keeps is of another version than 2
 */
export function refuseUnreadPackIndexes(repository: Repository): void {
  const directory = join(repository.common, PACK_DIR);
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.endsWith(PACK_INDEX_SUFFIX) || !packEntryKept(directory, name, names)) continue;
    const header = Buffer.alloc(PACK_INDEX_HEADER);
    const fd = openSync(join(directory, name), "r");
    try {
      readSync(fd, header, 0, PACK_INDEX_HEADER, 0);
    } finally {
      closeSync(fd);
    }
    if (
      header.readUInt32BE(0) !== PACK_INDEX_SIGNATURE ||
      header.readUInt32BE(4) !== PACK_INDEX_VERSION
    ) {
      throw new ObjectStoreError(
        `${join(directory, name)} is a pack index of a version other than 2, which the library does not read`,
      );
    }
  }
}

// The end of the entries area of an index of version 2 or 3 (the versions the library reads), walked entry by
// entry from the header; none where the version is another, which the library names itself.
function entriesEnd(bytes: Buffer): number | undefined {
  const version = bytes.readUInt32BE(INDEX_VERSION_OFFSET);
  if (!SCANNED_VERSIONS.has(version)) return undefined;

  const count = bytes.readUInt32BE(INDEX_COUNT_OFFSET);
  let offset = INDEX_HEADER;
  for (let entry = 0; entry < count; entry += 1) {
    const start = offset;
    const flags = bytes.readUInt16BE(start + ENTRY_FLAGS_OFFSET);
    offset += ENTRY_FIXED + ((flags & EXTENDED_FLAG) === 0 ? 0 : 2);
    const named = flags & NAME_LENGTH_MASK;
    offset = named < NAME_LENGTH_MASK ? offset + named : bytes.indexOf(0, offset);
    const length = offset - start;
    offset += ENTRY_ALIGNMENT - (length % ENTRY_ALIGNMENT);
  }

  return offset;
}

// Whether the index's trailing checksum is all zeros, as index.skipHash writes it.
function hasZeroChecksum(indexFile: string): boolean {
  try {
    const bytes = readFileSync(indexFile);

    return bytes.length > CHECKSUM_LENGTH && bytes.subarray(-CHECKSUM_LENGTH).equals(ZERO_CHECKSUM);
  } catch {
    return false;
  }
}

// The signatures of the index's extensions, in order; none where the index is absent or its version unscanned.
function extensionSignatures(indexFile: string): string[] {
  let bytes: Buffer;
  try {
    bytes = readFileSync(indexFile);
  } catch {
    return [];
  }
  if (bytes.length < INDEX_HEADER + CHECKSUM_LENGTH) return [];

  let offset = entriesEnd(bytes);
  if (offset === undefined) return [];
  const signatures: string[] = [];
  while (offset + EXTENSION_HEADER <= bytes.length - CHECKSUM_LENGTH) {
    signatures.push(bytes.toString("latin1", offset, offset + SIGNATURE_LENGTH));
    offset += EXTENSION_HEADER + bytes.readUInt32BE(offset + SIGNATURE_LENGTH);
  }

  return signatures;
}

/**
 * The entries of `repository`'s index, in its order, through the library's index manager (versions 2 and 3,
 * unmerged entries kept); none where no index stands yet.
 *
 * @throws {ObjectStoreError} the index carries an extension git requires a reader to understand (`link`, the split
 *   index; `sdir`, the sparse index), carries no checksum (index.skipHash), or is one the library does not read
 *   (version 4)
 */
export async function indexEntriesOf(repository: Repository): Promise<IndexEntry[]> {
  const indexFile = join(repository.own, INDEX_FILE);
  if (hasZeroChecksum(indexFile)) {
    throw new ObjectStoreError(
      `${indexFile} carries no checksum (index.skipHash), which the library requires`,
    );
  }
  const required = extensionSignatures(indexFile).find((signature) =>
    REQUIRED_SIGNATURE.test(signature),
  );
  if (required !== undefined) {
    throw new ObjectStoreError(
      `${indexFile} carries the ${required} extension, which this reader does not read`,
    );
  }

  const fs = new FileSystem(repositoryFs(repository));
  try {
    const entries = (await GitIndexManager.acquire(
      { fs, gitdir: repository.own, cache: {}, allowUnmerged: true },
      (index) => index.entriesFlat as ManagedEntry[],
    )) as ManagedEntry[];

    return entries.map((entry) => ({
      path: entry.path,
      mode: entry.mode,
      oid: entry.oid,
      stage: entry.flags.stage,
      assumeValid: entry.flags.assumeValid,
      skipWorktree: entry.flags.skipWorktree === true,
      intentToAdd: entry.flags.intentToAdd === true,
      stat: {
        ctimeSeconds: entry.ctimeSeconds,
        mtimeSeconds: entry.mtimeSeconds,
        ino: entry.ino,
        uid: entry.uid,
        gid: entry.gid,
        size: entry.size,
      },
    }));
  } catch (error) {
    throw new ObjectStoreError(
      `${indexFile} is one the library does not read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
