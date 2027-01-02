// The host's file system as tests lay, list and read it: the spellings of a directory a test hands to the code under
// test, each against the directory the kernel reaches by it; a listing that compares a name outside UTF-8 byte for
// byte; a workspace of a given size, for the tests that hand the code a tree too large to copy; and a tree read
// whole with its bytes, compared with itself later.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outputFileSync } from "fs-extra/esm";
import { pathsUnder } from "../../../src/shared/fs.ts";
import { errorCode } from "../../../src/shared/paths.ts";

/** Writes each of `files` under `root` at its relative path, the directories made as needed: the one way a test lays a placement's files. */
export function layUnder(root: string, files: Readonly<Record<string, string>>): void {
  for (const [path, text] of Object.entries(files)) outputFileSync(join(root, path), text);
}

/** How a test spells a directory to the code under test; `SPELLINGS` lists them. */
export type Spelling =
  "plain" | "bytes through a link" | "linked and `..`" | "linked and `..` into bytes";

/** A directory laid under a scratch directory, by its spelling. */
export interface SpelledDirectory {
  /** The directory as the code under test is given it. */
  readonly spelled: string;

  /** The directory the kernel reaches by that spelling, as bytes where its name is outside UTF-8. */
  readonly physical: string | Buffer;

  /** What the scratch directory lists once the spelling is laid, as `listed` gives it. */
  readonly laid: readonly string[];
}

/** How a spelling is laid: whether it needs a directory named outside UTF-8, and the laying itself. */
interface Layout {
  readonly bytes: boolean;
  lay(scratch: string): SpelledDirectory;
}

// "parent-" with a byte no UTF-8 decoding keeps.
const BYTES_DIRECTORY = Buffer.from([0x70, 0x61, 0x72, 0x65, 0x6e, 0x74, 0x2d, 0xff]);
const BYTES_NAME = BYTES_DIRECTORY.toString("latin1");
// The probe's name under the OS temp directory, a random run and then the same byte.
const BYTES_PROBE = "verbatim-bytes-probe-";
// What a file system says to a name it does not take: EILSEQ, APFS's by its documentation and unmeasured here, and
// the generic EINVAL.
const NAME_REFUSED = new Set(["EILSEQ", "EINVAL"]);
// How many empty files one directory of a made workspace holds before the next directory starts.
const FILES_PER_DIRECTORY = 1000;

// A plain subdirectory, the control; one named outside UTF-8 behind a link, where a path turned into text on its
// way to the kernel names another directory; one through a linked directory and `..`, where a lexical collapse of
// the spelling names another directory; and both at once, where the spelling is text and the kernel's directory is
// not.
const LAYOUTS: Readonly<Record<Spelling, Layout>> = {
  plain: {
    bytes: false,
    lay(scratch) {
      const plain = join(scratch, "plain");
      mkdirSync(plain);

      return { spelled: plain, physical: plain, laid: ["plain"] };
    },
  },
  "bytes through a link": {
    bytes: true,
    lay(scratch) {
      const bytes = bytesDirectory(scratch);
      mkdirSync(bytes);
      symlinkSync(bytes, join(scratch, "linked"));

      return { spelled: join(scratch, "linked"), physical: bytes, laid: ["linked", BYTES_NAME] };
    },
  },
  "linked and `..`": {
    bytes: false,
    lay(scratch) {
      const out = join(scratch, "real", "out");
      mkdirSync(join(scratch, "real", "sub"), { recursive: true });
      mkdirSync(out);
      symlinkSync(join(scratch, "real", "sub"), join(scratch, "linked"));

      return { spelled: `${scratch}/linked/../out`, physical: out, laid: ["linked", "real"] };
    },
  },
  "linked and `..` into bytes": {
    bytes: true,
    lay(scratch) {
      const bytes = bytesDirectory(scratch);
      const out = Buffer.concat([bytes, Buffer.from("/out")]);
      mkdirSync(bytes);
      mkdirSync(Buffer.concat([bytes, Buffer.from("/sub")]));
      mkdirSync(out);
      symlinkSync(Buffer.concat([bytes, Buffer.from("/sub")]), join(scratch, "linked"));

      return { spelled: `${scratch}/linked/../out`, physical: out, laid: ["linked", BYTES_NAME] };
    },
  },
};

/** Every spelling, the plain control first. */
export const SPELLINGS = Object.keys(LAYOUTS) as readonly Spelling[];

function bytesDirectory(scratch: string): Buffer {
  return Buffer.concat([Buffer.from(`${scratch}/`), BYTES_DIRECTORY]);
}

/**
 * `count` directory entries made under `root`, made when missing: directories of up to a thousand empty files each,
 * every directory and every file one entry, as a walk that counts entries sees them.
 */
export function entriesUnder(root: string, count: number): void {
  mkdirSync(root, { recursive: true });
  let directory = root;
  for (let made = 0; made < count; made += 1) {
    if (made % (FILES_PER_DIRECTORY + 1) === 0) {
      directory = join(root, `d${made / (FILES_PER_DIRECTORY + 1)}`);
      mkdirSync(directory);
      continue;
    }

    writeFileSync(join(directory, `f${made}`), "");
  }
}

/** Every path under `dir`, a file with its bytes as base64, a directory as the word and a link as its target, never followed: a tree as it stands, compared whole with itself later. */
export function treeSnapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    pathsUnder(dir, () => true).map((path) => [path, cellOf(join(dir, path))]),
  );
}

function cellOf(at: string): string {
  const stat = lstatSync(at);
  if (stat.isSymbolicLink()) return `link:${readlinkSync(at)}`;

  return stat.isDirectory() ? "directory" : readFileSync(at).toString("base64");
}

/** What `directory` lists, sorted, each name as latin1 text, so a name outside UTF-8 compares byte for byte. */
export function listed(directory: string | Buffer): string[] {
  return readdirSync(directory, { encoding: "buffer" })
    .map((name) => name.toString("latin1"))
    .sort();
}

/**
 * Whether the file system under the OS temp directory takes a name outside UTF-8, probed by making and removing
 * one: APFS refuses such a name, so the spellings that need one (needsByteNames) are skipped there by name.
 *
 * @throws {Error} the probe failed for any reason but the name
 */
export function byteNamesTaken(): boolean {
  const probe = Buffer.concat([
    Buffer.from(`${tmpdir()}/${BYTES_PROBE}${randomBytes(4).toString("hex")}-`),
    Buffer.from([0xff]),
  ]);
  try {
    mkdirSync(probe);
  } catch (error) {
    const code = errorCode(error);
    if (code !== undefined && NAME_REFUSED.has(code)) return false;

    throw error;
  }
  rmdirSync(probe);

  return true;
}

/** Whether `spelling` lays a directory named outside UTF-8, which needs byteNamesTaken. */
export function needsByteNames(spelling: Spelling): boolean {
  return LAYOUTS[spelling].bytes;
}

/** Lays `spelling` under `scratch`: the directories and the link it takes, made there. */
export function spelledDirectory(scratch: string, spelling: Spelling): SpelledDirectory {
  return LAYOUTS[spelling].lay(scratch);
}

/**
 * Whether `directory` refuses this process a write, probed by making and removing one entry under it: EACCES is
 * the refusal, a probe made and removed is none, and any other failure is raised, so a full disk never reads as
 * a mode the process bypasses.
 *
 * @throws {Error} the probe failed for any reason but the refusal
 */
function deniesWrites(directory: string): boolean {
  const probe = join(directory, `probe-${randomBytes(4).toString("hex")}`);
  try {
    mkdirSync(probe);
  } catch (error) {
    if (errorCode(error) === "EACCES") return true;

    throw error;
  }
  rmdirSync(probe);

  return false;
}

/** A directory laid under the OS temp directory with mode 0555, and whether it refuses this process a write; disposed, its scratch root goes. */
export interface LockedDirectory extends Disposable {
  /** The scratch root holding `path` alone. */
  readonly root: string;

  /** The locked directory. */
  readonly path: string;

  /** Whether a write under `path` is refused (deniesWrites); a process the mode does not stop reads false. */
  readonly denied: boolean;
}

/** Lays a mode-0555 directory under a scratch root for the tests that need a write refused, probed once at the laying. */
export function lockedDirectory(): LockedDirectory {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-locked-"));
  const root = scratch.path;
  const path = join(root, "locked");
  mkdirSync(path);
  chmodSync(path, 0o555);

  return {
    root,
    path,
    denied: deniesWrites(path),
    [Symbol.dispose]: () => {
      chmodSync(path, 0o755);
      scratch[Symbol.dispose]();
    },
  };
}
