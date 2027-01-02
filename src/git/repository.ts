// Where a workspace's repository is, read from the files as git itself finds it (setup.c): the nearest directory up
// from the tree whose `.git` directory or file reads as a git directory, the walk stopping at a filesystem boundary
// as git's does with discovery across filesystems off, and no work tree where the configuration git's format check
// reads says bare or puts the work tree elsewhere than the tree; with it HEAD's target and the two refs the harness
// names, HEAD's branch and the remote's default branch, each symbolic chain followed as git follows it. No git
// binary runs: the harness asks the git on its own PATH, so a reading stands only where one is there to ask, and
// answers what that git would from the same files.

import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import which from "which";
import { isDirectorySync, isFileSync } from "../shared/fs.ts";
import { isUnderFile, within } from "../shared/paths.ts";
import {
  booleanOf,
  type ClaimedRepository,
  type ConfigEntry,
  ConfigError,
  entriesOrNone,
  type GitConfiguration,
  gitConfiguration,
  integerOf,
  isKey,
  LARGEST_INT,
  lastValue,
  maybeBoolean,
  namesHomeFile,
  SYSTEM_FILES,
} from "./config.ts";

const GIT_PROGRAM = "git";
// What a spawn with no PATH searches (execvp's default path), which the harness's own spawn of git falls back to.
const DEFAULT_PATH = "/usr/bin:/bin";
const GIT_ENTRY = ".git";
const HEAD_FILE = "HEAD";
const COMMON_DIR_FILE = "commondir";
const PACKED_REFS_FILE = "packed-refs";
/** The object format git works in where the repository's format declares none. */
export const SHA1_FORMAT = "sha1";
const OBJECT_FORMAT = "extensions.objectFormat";
// A gitfile past this size is none to git (read_gitfile_gently's max_file_size).
const LARGEST_GITFILE = 1024 * 1024;
// A loose ref's object id as parse_loose_ref_contents reads it: hex in either letter case, whitespace and anything
// after it passed over.
const LOOSE_OBJECT_ID = /^([0-9a-fA-F]{40})(?:\s|$)/;
const LOCAL_CONFIG_FILE = "config";
const WORKTREE_CONFIG_FILE = "config.worktree";
const WORKTREE_EXTENSION = "extensions.worktreeConfig";
const FORMAT_VERSION = "core.repositoryformatversion";
const EXTENSIONS_SECTION = "extensions";
// The repository formats git reads (verify_repository_format, measured at 2.56.1): under version 1 every extension
// must be known and its value one git reads; under version 0 the extensions a later format introduced refuse the
// repository and any other is passed over; past version 1 the repository is refused; with no version the format's
// settings say nothing.
const LAST_FORMAT_VERSION = 1;
// The version git clears the format at, which a missing version reads as (read_repository_format); a version
// below it is read with its core settings and no extension judged; every other value up to the last is a version.
const CLEARED_VERSION = -1;
const KNOWN_EXTENSIONS = new Set(["noop", "preciousobjects", "partialclone", "worktreeconfig"]);
const LATER_EXTENSIONS = new Set([
  "noop-v1",
  "objectformat",
  "compatobjectformat",
  "refstorage",
  "relativeworktrees",
  "submodulepathconfig",
]);
const NOOP_EXTENSIONS = new Set(["noop", "noop-v1"]);
const BOOLEAN_EXTENSIONS = new Set([
  "preciousobjects",
  "worktreeconfig",
  "relativeworktrees",
  "submodulepathconfig",
]);
// The values git reads for the named extensions, letter case kept (measured at 2.56.1: `SHA1` and `FILES` are
// refused, `files://x` is read as files).
const EXTENSION_VALUES: Readonly<Record<string, RegExp>> = {
  objectformat: /^(?:sha1|sha256)$/,
  compatobjectformat: /^(?:sha1|sha256)$/,
  refstorage: /^(?:files|reftable)(?::\/\/.*)?$/,
};
const OBJECTS_DIR = "objects";
const REFS_DIR = "refs";
// A `.git` file's one line (read_gitfile_gently): the git directory, relative to the file's directory when relative.
const GITFILE_PREFIX = "gitdir: ";
const SYMREF_PREFIX = "ref:";
const REFS_PREFIX = "refs/";
const HEADS_PREFIX = "refs/heads/";
const REMOTE_HEAD_REF = "refs/remotes/origin/HEAD";
const REMOTE_REFS_PREFIX = "refs/remotes/origin/";
const MAIN_BRANCH_DEFAULT = "main";
const DETACHED_BRANCH = "HEAD";
// A symbolic ref is followed this many links before git gives up (SYMREF_MAXDEPTH).
const SYMREF_DEPTH = 5;
// validate_headref reads this many bytes of HEAD (one short of its buffer), and takes a symref by its `refs/`
// prefix after any of git's whitespace or a detached head by a hex id of either hash's length in either letter
// case, whatever follows.
const HEAD_READ_BYTES = 255;
const OBJECT_ID_PREFIX = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})/;
// git's own isspace: the space, tab, line feed, and carriage return, which it skips after `ref:` and cuts from a
// symref's end.
const LEADING_SPACE = /^[ \t\r\n]+/;
const TRAILING_SPACE = /[ \t\r\n]+$/;
// The refs backend git keeps outside the files this reads (extensions.refStorage), spelled bare or as a URI.
const REFTABLE = /^reftable(?::\/\/.*)?$/;
/** The ref namespaces git keeps per worktree (path.c common_list): a ref under these lives in the worktree's own directory. */
export const PER_WORKTREE_REF_PREFIXES = [
  "refs/bisect/",
  "refs/worktree/",
  "refs/rewritten/",
] as const;

/**
 * A tree's repository as git reads it: the work tree's top level, git's own directory for it, and the repository's
 * common directory, each a real path; the own directory as git spells it before resolving a link (`<tree>/.git`,
 * or a gitfile's named path); whether the repository's format turns on the worktree's own configuration file; and
 * the object format the repository's format settles on (`extensions.objectFormat` where the format's version reads
 * it, sha1 where the version clears the format).
 */
export interface Repository {
  readonly top: string;
  readonly own: string;
  readonly common: string;
  readonly spelled: string;
  readonly worktreeConfig: boolean;
  readonly objectFormat: string;
}

/** What HEAD stands at: the ref at the end of its symbolic chain (one that may not exist yet, on an unborn branch), or the object a detached head names, in lower case. */
export type HeadTarget =
  { readonly ref: string; readonly oid?: never } | { readonly oid: string; readonly ref?: never };

/**
 * What discovery makes of a `.git` entry, git's format check's outcomes kept apart: a repository with a work tree
 * holding the tree; a bare one (its `top` the directory holding the `.git`, as a caller falling back to that
 * directory takes it); a state git stops at, by name (a format it refuses, a `core.worktree` placing the tree
 * outside the work tree, a gitfile naming no git directory); or none, no git directory at all, where git walks on.
 */
export type RootedRepository =
  | { readonly kind: "work-tree"; readonly repository: Repository }
  | { readonly kind: "bare"; readonly repository: Repository }
  | { readonly kind: "refused"; readonly state: string }
  | { readonly kind: "none" };

const NONE: RootedRepository = { kind: "none" };

/** How git's format check places the work tree: none where bare, elsewhere than the tree under core.worktree, whether the worktree's own configuration file is on, and the object format; or a format git refuses outright, by its state. */
type WorkTreeSetting =
  | {
      readonly bare: boolean;
      readonly workTree: string | undefined;
      readonly worktreeConfig: boolean;
      readonly objectFormat: string;
    }
  | { readonly refused: string };

/** A ref the reader cannot follow as git would. */
export class RefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefError";
  }
}

/** Whether a git program stands on `path`, the PATH the harness starts from; one with none searches the default path, as the harness's own spawn would. */
export function gitOnPath(path: string | undefined): boolean {
  const searched = path === undefined || path === "" ? DEFAULT_PATH : path;

  return which.sync(GIT_PROGRAM, { nothrow: true, path: searched }) !== null;
}

// Whether HEAD at `path` reads as git's validate_headref takes it: a symlink under `refs/`, a symref under `refs/`,
// or a detached head.
function headStandsAt(path: string): boolean {
  let info: ReturnType<typeof lstatSync>;
  try {
    info = lstatSync(path);
  } catch {
    return false;
  }
  if (info.isSymbolicLink()) return readlinkSync(path).startsWith(REFS_PREFIX);

  let text: string;
  try {
    text = readFileSync(path).subarray(0, HEAD_READ_BYTES).toString("latin1");
  } catch {
    return false;
  }
  if (text.startsWith(SYMREF_PREFIX)) {
    return text.slice(SYMREF_PREFIX.length).replace(LEADING_SPACE, "").startsWith(REFS_PREFIX);
  }

  return OBJECT_ID_PREFIX.test(text);
}

/** A git directory's common directory, and whether a `commondir` file names it (a linked worktree's, whatever it names). */
interface CommonDirectory {
  readonly common: string;
  readonly separate: boolean;
}

// The common directory of the git directory `own`: the one its `commondir` file names (the whole file with its
// trailing line ends cut), relative to it when relative, else itself (get_common_dir_noenv); nothing for a file of
// no bytes at all, which git fails to read (one holding a line end alone names the directory itself).
function commonDirOf(own: string): CommonDirectory | undefined {
  const text = textOf(spelledUnder(own, COMMON_DIR_FILE));
  if (text === undefined) return { common: own, separate: false };
  if (text === "") return undefined;
  const named = text.replace(/[\r\n]+$/, "");

  return { common: named === "" ? own : spelledUnder(own, named), separate: true };
}

// The common directory of `own` where `own` is a git directory (is_git_directory): a valid HEAD of its own, and the
// objects and refs directories at its common directory; nothing otherwise.
function gitDirectoryAt(own: string): CommonDirectory | undefined {
  // The paths under `own` keep its spelling (`spelledUnder`, never a normalizing join), so a `..` after a link in a
  // gitfile's target goes through the link as the kernel takes it.
  if (!headStandsAt(spelledUnder(own, HEAD_FILE))) return undefined;

  const found = commonDirOf(own);
  if (found === undefined) return undefined;
  // is_git_directory asks for the two directories with search permission (access X_OK).
  for (const name of [OBJECTS_DIR, REFS_DIR]) {
    const directory = spelledUnder(found.common, name);
    if (!isDirectorySync(directory)) return undefined;
    try {
      accessSync(directory, constants.X_OK);
    } catch {
      return undefined;
    }
  }

  return found;
}

// Whether one extension entry's name is one git accepts under `version` (verify_repository_format): known (a
// subsection makes an unknown name), of a format no later than the version's; its value is `extensionValueRead`'s.
function extensionAccepted(entry: ConfigEntry, version: number): boolean {
  if (entry.subsection !== undefined) return version === 0;
  const name = entry.name;
  if (version === 0 && !KNOWN_EXTENSIONS.has(name)) return !LATER_EXTENSIONS.has(name);

  return KNOWN_EXTENSIONS.has(name) || LATER_EXTENSIONS.has(name);
}

// Whether one known extension entry's value is one git reads (git dies on the way otherwise): a boolean for the
// boolean ones, a word of the list for the valued ones, a value at all where the name takes one; the two noops
// take anything or none; an unknown name's value is never read.
function extensionValueRead(entry: ConfigEntry): boolean {
  const name = entry.name;
  if (
    entry.subsection !== undefined ||
    (!KNOWN_EXTENSIONS.has(name) && !LATER_EXTENSIONS.has(name))
  ) {
    return true;
  }
  if (BOOLEAN_EXTENSIONS.has(name)) return maybeBoolean(entry) !== undefined;
  if (entry.bare) return NOOP_EXTENSIONS.has(name);

  const values = EXTENSION_VALUES[name];

  return values === undefined || values.test(entry.value);
}

// Whether every extension entry's value is one git reads, whatever the format's version.
function extensionValuesRead(entries: readonly ConfigEntry[]): boolean {
  return entries.filter((entry) => entry.section === EXTENSIONS_SECTION).every(extensionValueRead);
}

// Whether the format's extensions are ones git accepts under `version` (verify_repository_format).
function extensionsAccepted(entries: readonly ConfigEntry[], version: number): boolean {
  return entries
    .filter((entry) => entry.section === EXTENSIONS_SECTION)
    .every((entry) => extensionAccepted(entry, version));
}

// How git's format check places the work tree (check_repository_format_gently, measured at 2.56.1): with no
// core.repositoryformatversion the format's settings say nothing; a version past git's, or an extension git
// refuses under it, refuses the repository; else core.bare and core.worktree come from the common directory's
// config, the worktree's own config.worktree overriding them under extensions.worktreeConfig in the main checkout
// and a linked worktree alike, and in a linked worktree without the extension the common file's two say nothing,
// so a bare repository's linked worktree has a work tree. The object format is the extension's where a version
// stands (below the cleared one included: git takes the hash algorithm before it judges the extensions) and sha1
// where the version is missing or the cleared one, which git reads as no format at all (measured at 2.56.1: a
// sha1 repository declaring sha256 under no version logs in sha1; under version 1 it is broken).
function workTreeSetting(own: string, common: string, separate: boolean): WorkTreeSetting {
  const commonEntries = entriesOrNone(join(common, LOCAL_CONFIG_FILE));
  const spelledVersion = lastValue(commonEntries, FORMAT_VERSION);
  const version =
    spelledVersion === undefined ? CLEARED_VERSION : integerOf(spelledVersion, LARGEST_INT);
  if (version === undefined || version > LAST_FORMAT_VERSION) {
    return { refused: `declares ${FORMAT_VERSION} ${spelledVersion}, which git refuses` };
  }
  // An extension's value is read before the format is judged, so one git cannot read refuses the repository
  // whatever the version; with no version, or the one git clears at, the format's settings then say nothing.
  if (!extensionValuesRead(commonEntries)) {
    return { refused: "declares an extension with a value git cannot read" };
  }
  if (version === CLEARED_VERSION) {
    return { bare: false, workTree: undefined, worktreeConfig: false, objectFormat: SHA1_FORMAT };
  }

  const objectFormat = lastValue(commonEntries, OBJECT_FORMAT) ?? SHA1_FORMAT;
  // Below the cleared version git reads the common file's two and judges no extension (it returns before
  // verify_repository_format and the worktree override), the extension still turning the worktree file on for
  // every later configuration read.
  if (version < CLEARED_VERSION) {
    return coreSetting(commonEntries, worktreeConfigRead(commonEntries) ?? false, objectFormat);
  }
  if (!extensionsAccepted(commonEntries, version)) {
    return { refused: `declares an extension git refuses under ${FORMAT_VERSION} ${version}` };
  }

  const worktreeConfig = worktreeConfigRead(commonEntries);
  if (worktreeConfig === undefined) {
    return { refused: `declares ${WORKTREE_EXTENSION} as no boolean git reads` };
  }
  if (separate && !worktreeConfig) {
    return { bare: false, workTree: undefined, worktreeConfig, objectFormat };
  }

  return coreSetting(
    worktreeConfig
      ? [...commonEntries, ...entriesOrNone(join(own, WORKTREE_CONFIG_FILE))]
      : commonEntries,
    worktreeConfig,
    objectFormat,
  );
}

// What extensions.worktreeConfig says in the common file: its last entry as a boolean, false where none stands,
// nothing where git reads no boolean.
function worktreeConfigRead(entries: readonly ConfigEntry[]): boolean | undefined {
  return maybeBoolean(entries.findLast((entry) => isKey(entry, WORKTREE_EXTENSION)) ?? UNSET_ENTRY);
}

// The entry a missing setting reads as: false.
const UNSET_ENTRY: ConfigEntry = {
  section: "",
  subsection: undefined,
  name: "",
  value: "false",
  bare: false,
};

// core.bare and core.worktree as `entries` set them, beside the format's object format; a value git refuses
// refuses the repository.
function coreSetting(
  entries: readonly ConfigEntry[],
  worktreeConfig: boolean,
  objectFormat: string,
): WorkTreeSetting {
  try {
    return {
      bare: booleanOf(entries, "core.bare", false),
      workTree: lastValue(entries, "core.worktree"),
      worktreeConfig,
      objectFormat,
    };
  } catch (error) {
    if (error instanceof ConfigError) return { refused: error.message };
    throw error;
  }
}

// The repository a git directory `own` found at `top` is, for a reading of `tree` (a real path at or under
// `top`), `spelled` the directory as git spells it (`own` itself for a `.git` directory, the real path for a
// gitfile's target, which git resolves on reading): none where `own` is no git directory; bare where the format
// says so; refused where the format is one git refuses, or puts the work tree (core.worktree, relative to the git
// directory) where it is not, or nowhere `tree` sits (setup_explicit_git_dir).
function repositoryOf(top: string, own: string, tree: string, spelled = own): RootedRepository {
  const located = gitDirectoryAt(own);
  if (located === undefined) return NONE;
  const common = located.common;

  const real = realpathSync.native(own);
  const setting = workTreeSetting(real, realpathSync.native(common), located.separate);
  if ("refused" in setting) return { kind: "refused", state: setting.refused };

  const found = {
    own: real,
    common: realpathSync.native(common),
    spelled,
    worktreeConfig: setting.worktreeConfig,
    objectFormat: setting.objectFormat,
  };
  if (setting.bare) return { kind: "bare", repository: { top, ...found } };
  if (setting.workTree === undefined) return { kind: "work-tree", repository: { top, ...found } };

  // The path is walked as the kernel walks it (a `..` after a link goes through the link), never collapsed first.
  let configured: string;
  try {
    configured = realpathSync.native(spelledUnder(real, setting.workTree));
  } catch {
    return {
      kind: "refused",
      state: `places its work tree at ${setting.workTree}, which the kernel does not settle`,
    };
  }
  if (tree !== configured && !tree.startsWith(`${configured}/`)) {
    return { kind: "refused", state: `places its work tree at ${configured}, outside ${tree}` };
  }

  return { kind: "work-tree", repository: { top: configured, ...found } };
}

/** What a `.git` file holds: the git directory its `gitdir:` line names (under the file's directory when relative, as spelled), or that it cannot be read at all, or nothing where it is no gitfile to git. */
type Gitfile = { readonly target: string } | "unreadable" | undefined;

/** The path a `.git` file's text names (read_gitfile_gently): the `gitdir:` line's path as spelled, its trailing line ends cut; nothing where the text is no gitfile to git. */
export function gitfilePath(text: string): string | undefined {
  const line = text.replace(/[\r\n]+$/, "");

  return line.startsWith(GITFILE_PREFIX) ? line.slice(GITFILE_PREFIX.length) : undefined;
}

// A `.git` file as read_gitfile_gently reads it: none past git's size cap, unreadable where it cannot be opened,
// else the `gitdir:` line's path, spelled under the file's directory (the kernel walks it, a `..` after a link
// through the link).
function gitfileOf(file: string): Gitfile {
  let text: string;
  try {
    if (statSync(file).size > LARGEST_GITFILE) return undefined;
    text = readFileSync(file, "utf8");
  } catch {
    return "unreadable";
  }
  const named = gitfilePath(text);

  return named === undefined ? undefined : { target: spelledUnder(dirname(file), named) };
}

// The git directory a readable `.git` file names, nothing otherwise.
function gitfileTarget(file: string): string | undefined {
  const read = gitfileOf(file);

  return typeof read === "object" ? read.target : undefined;
}

// A path a repository file names, under `base` when relative, its spelling kept whole (no `..` collapsed), so the
// kernel places it as it places it for git: a `..` after a link goes through the link.
function spelledUnder(base: string, path: string): string {
  return path.startsWith("/") ? path : `${base}/${path}`;
}

// The repository a `.git` file at `file` names, its directory `top`, for a reading of `tree`: the gitfile's
// directory where it is a git directory, spelled by its real path as git resolves it; refused otherwise, as git
// stops with an error there rather than walking on.
function repositoryOfGitfile(top: string, file: string, tree: string): RootedRepository {
  const own = gitfileTarget(file);
  if (own === undefined) {
    return { kind: "refused", state: "is a gitfile naming no directory, which git stops at" };
  }

  return repositoryNamed(top, own, tree);
}

// The repository the git directory `own` a gitfile names is, for the directory `top` and a reading of `tree`:
// refused where it is no directory or no git directory, as git stops with an error there rather than walking on.
function repositoryNamed(top: string, own: string, tree: string): RootedRepository {
  if (!isDirectorySync(own)) {
    return {
      kind: "refused",
      state: `is a gitfile naming ${own}, no directory, which git stops at`,
    };
  }
  const found = repositoryOf(top, own, tree, realpathSync.native(own));

  return found.kind === "none"
    ? { kind: "refused", state: `is a gitfile naming ${own}, no git directory, which git stops at` }
    : found;
}

// The repository with a work tree, where `found` is one.
function repositoryFound(found: RootedRepository): Repository | undefined {
  return found.kind === "work-tree" ? found.repository : undefined;
}

/**
 * What stands at `directory` as a repository rooted there, as a submodule's checkout stands under its
 * superproject: a repository with a work tree, a bare one, a state git stops at, or none; by its own `.git`
 * directory or file, or by `own`, the git directory a caller placed for its `.git` file where the kernel the
 * harness runs under walks the file's path otherwise than this host's (a fence showing the directory elsewhere).
 */
export function rootedRepositoryAt(directory: string, own?: string): RootedRepository {
  let dir: string;
  try {
    dir = realpathSync.native(directory);
  } catch {
    return NONE;
  }
  if (own !== undefined) return repositoryNamed(dir, own, dir);

  const entry = join(dir, GIT_ENTRY);
  if (isDirectorySync(entry)) return repositoryOf(dir, entry, dir);
  if (isFileSync(entry)) return repositoryOfGitfile(dir, entry, dir);

  return NONE;
}

/** The repository whose work tree is `directory` itself (`rootedRepositoryAt`); nothing where none with a work tree stands there. */
export function repositoryRootedAt(directory: string): Repository | undefined {
  return repositoryFound(rootedRepositoryAt(directory));
}

/**
 * The repository's main work tree: the top where git's own directory is the common one (a main checkout, a
 * separate git directory's tree included), else, for a linked worktree, what `git worktree list` names first
 * (worktree.c get_main_worktree): the common directory less its `.git` name, the main checkout or the bare
 * repository itself.
 */
export function mainWorkTreeOf({
  own,
  common,
  top,
}: Pick<Repository, "own" | "common" | "top">): string {
  if (own === common) return top;

  return basename(common) === GIT_ENTRY ? dirname(common) : common;
}

/**
 * The git directory of a repository rooted at `directory` by its own `.git` directory or file, bare or not, as
 * diff-lib's check_removed asks before resolving its HEAD (resolve_gitlink_ref): the readers' shape, with the
 * directory as its work tree and sha1 as its object format whatever the configuration says (its HEAD is read as
 * a sha1 id); nothing where none stands there.
 */
export function gitDirectoryRootedAt(directory: string): Repository | undefined {
  let dir: string;
  try {
    dir = realpathSync.native(directory);
  } catch {
    return undefined;
  }
  const entry = join(dir, GIT_ENTRY);
  let own: string | undefined;
  if (isDirectorySync(entry)) own = entry;
  else if (isFileSync(entry)) own = gitfileTarget(entry);
  if (own === undefined) return undefined;
  const found = gitDirectoryAt(own);
  if (found === undefined) return undefined;

  return {
    top: dir,
    own: realpathSync.native(own),
    common: realpathSync.native(found.common),
    spelled: own,
    worktreeConfig: false,
    objectFormat: SHA1_FORMAT,
  };
}

/**
 * Whether a repository of its own stands at `directory`, as the untracked walk of the repository whose git
 * directory is `own` asks (is_nonbare_repository_dir, treat_directory): a `.git` that is a git directory, or a
 * file naming one on its `gitdir:` line, each reached through a link where it is one; a `.git` that cannot be
 * read counts as one, as git takes the cautious side there, one that cannot be stat'ed (a dangling link) or is no
 * regular file (a pipe) as none; and `own` itself, reached through a link, is no repository of its own.
 */
export function nestedRepositoryAt(directory: string, own: string): boolean {
  const entry = join(directory, GIT_ENTRY);
  let info: ReturnType<typeof statSync>;
  try {
    info = statSync(entry);
  } catch {
    return false;
  }

  let nested: boolean;
  if (info.isDirectory()) {
    nested = gitDirectoryAt(entry) !== undefined;
  } else if (info.isFile()) {
    const read = gitfileOf(entry);
    if (read === "unreadable") return true;
    nested = typeof read === "object" && gitDirectoryAt(read.target) !== undefined;
  } else {
    // A pipe or a socket is no gitfile to git, which never opens it.
    return false;
  }
  if (!nested) return false;
  try {
    return realpathSync.native(entry) !== own;
  } catch {
    return true;
  }
}

/**
 * The repository whose work tree holds `tree`, as git's discovery finds it (setup_git_directory_gently): up from
 * the tree's real path, the first `.git` directory that is a git directory ends the walk, with a work tree or
 * (declared bare) without one, a `.git` file names one or ends the walk, a directory that is itself a git
 * directory (a bare repository) ends it with no work tree, and so does the filesystem's boundary; nothing where
 * the tree is missing, no repository holds it, or the configuration leaves the tree outside the work tree.
 *
 * isomorphic-git's findRoot stops at the first `.git` entry and reads nothing of it.
 * A checkout whose config says `core.bare = true` is a work tree to it, and a bare repository is the checkout above
 * it or none (NotFoundError).
 */
export function repositoryAt(tree: string): Repository | undefined {
  let start: string;
  let device: number;
  try {
    start = realpathSync.native(tree);
    device = statSync(start).dev;
  } catch {
    return undefined;
  }

  let dir = start;
  for (;;) {
    const entry = join(dir, GIT_ENTRY);
    if (isDirectorySync(entry)) {
      const found = repositoryOf(dir, entry, start);
      if (found.kind !== "none") return repositoryFound(found);
    } else if (isFileSync(entry)) {
      return repositoryFound(repositoryOfGitfile(dir, entry, start));
    } else if (existsSync(entry) || gitDirectoryAt(dir) !== undefined) {
      // A `.git` that is neither (a pipe) stops git with an error, as a bare repository's directory stops it.
      return undefined;
    }

    const parent = dirname(dir);
    if (parent === dir || statSync(parent).dev !== device) return undefined;
    dir = parent;
  }
}

/**
 * Whether the repository keeps its refs in reftable files, which this reader does not read (extensions.refStorage).
 */
export function keepsReftable(repository: Repository): boolean {
  const entries = entriesOrNone(join(repository.common, LOCAL_CONFIG_FILE));

  return REFTABLE.test(lastValue(entries, "extensions.refStorage") ?? "");
}

// The file a ref's loose form stands in: the worktree's own directory for a per-worktree ref, the common one else.
function refFile(repository: Repository, ref: string): string {
  const own =
    ref === HEAD_FILE || PER_WORKTREE_REF_PREFIXES.some((prefix) => ref.startsWith(prefix));

  return join(own ? repository.own : repository.common, ref);
}

// The whole text of a small file; nothing where it cannot be read.
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

// What the loose file of `ref` names (parse_loose_ref_contents): the symref it points at, `ref:` then any of git's
// whitespace (a line end included) then the name with its trailing whitespace cut, or as a symlink into `refs/`
// (a link elsewhere is followed and its file read, as the files backend reads it); nothing where it holds an
// object id or no file stands, a file in a directory's place on the way included (a packed ref is never symbolic).
function symrefTarget(repository: Repository, ref: string): string | undefined {
  const file = refFile(repository, ref);
  let info: Stats | undefined;
  try {
    info = lstatSync(file, { throwIfNoEntry: false });
  } catch (error) {
    if (isUnderFile(error)) return undefined;
    throw error;
  }
  if (info === undefined) return undefined;
  if (info.isSymbolicLink()) {
    const target = readlinkSync(file);
    if (target.startsWith(REFS_PREFIX)) return target;
  }

  const text = textOf(file) ?? "";
  if (!text.startsWith(SYMREF_PREFIX)) return undefined;

  return text.slice(SYMREF_PREFIX.length).replace(LEADING_SPACE, "").replace(TRAILING_SPACE, "");
}

// The ref a symbolic chain from `ref` ends at, as refs_resolve_ref_unsafe follows it: `ref` itself where it is no
// symref; refused past git's own depth. Not isomorphic-git's resolveRef: it answers a Promise, where the derive reads
// synchronously (src/git/sync.ts), and a name with no file falls through `refs/`, `refs/tags/`, `refs/heads/` and
// `refs/remotes/` in turn, so HEAD on an unborn branch is not found, where git's chain ends at the branch's name.
function resolvedSymref(repository: Repository, ref: string): string {
  let current = ref;
  for (let depth = 0; depth < SYMREF_DEPTH; depth += 1) {
    const target = symrefTarget(repository, current);
    if (target === undefined) return current;
    current = target;
  }

  throw new RefError(
    `${ref} is a symbolic ref chain past ${SYMREF_DEPTH} links, which git refuses`,
  );
}

/**
 * What HEAD stands at: the ref its symbolic chain ends at, or the object a detached head names.
 *
 * @throws {RefError} the chain runs past git's depth, or HEAD reads as neither
 */
export function headTarget(repository: Repository): HeadTarget {
  if (symrefTarget(repository, HEAD_FILE) !== undefined) {
    return { ref: resolvedSymref(repository, HEAD_FILE) };
  }

  const oid = OBJECT_ID_PREFIX.exec(textOf(join(repository.own, HEAD_FILE)) ?? "")?.[0];
  if (oid === undefined) throw new RefError("HEAD names neither a ref nor an object");

  return { oid: oid.toLowerCase() };
}

// The object a packed ref names (refs/packed-backend.c): a line of the object id, a space, and the name; the header
// and a peeled line (`^`) passed over; nothing where the file or the name is absent.
function packedRefOid(repository: Repository, ref: string): string | undefined {
  const text = textOf(join(repository.common, PACKED_REFS_FILE));
  if (text === undefined) return undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.startsWith("^")) continue;
    const space = line.indexOf(" ");
    if (space === -1 || line.slice(space + 1) !== ref) continue;
    const oid = LOOSE_OBJECT_ID.exec(line.slice(0, space))?.[1];
    if (oid !== undefined) return oid.toLowerCase();
  }

  return undefined;
}

/**
 * The object HEAD names, in lower case: a detached head's, or its branch's from the loose ref file (hex in either
 * letter case, whitespace and anything after it passed over, as the files backend reads it) or the packed refs;
 * nothing on an unborn branch. Read here rather than by the library, whose lookup of a name tries other
 * namespaces too (`refs/heads/refs/heads/x` for an unborn `refs/heads/x`).
 *
 * @throws {RefError} HEAD's chain runs past git's depth or reads as neither a ref nor an object, or the branch's
 *   loose file holds bytes the files backend reads as no object id
 */
export function headOid(repository: Repository): string | undefined {
  const target = headTarget(repository);
  if (target.oid !== undefined) return target.oid;
  const text = textOf(refFile(repository, target.ref));
  if (text === undefined) return packedRefOid(repository, target.ref);
  const oid = LOOSE_OBJECT_ID.exec(text)?.[1];
  if (oid === undefined) {
    throw new RefError(`${target.ref} holds bytes git's files backend reads as no object id`);
  }

  return oid.toLowerCase();
}

/**
 * The branch HEAD stands on, as git's own configuration conditions read it (include_by_branch): the name under
 * `refs/heads/` at the end of HEAD's symbolic chain, a branch named `HEAD` included; nothing for a detached head
 * or a chain ending elsewhere.
 *
 * @throws {RefError} the chain runs past git's depth
 */
export function headBranch(repository: Repository): string | undefined {
  const target = headTarget(repository);
  if (target.ref === undefined || !target.ref.startsWith(HEADS_PREFIX)) return undefined;

  return target.ref.slice(HEADS_PREFIX.length);
}

/**
 * The branch HEAD names, as `git branch --show-current` prints it: the name under `refs/heads/` at the end of
 * HEAD's symbolic chain, `HEAD` for a detached head.
 *
 * @throws {RefError} HEAD's chain ends outside `refs/heads/`, or runs past git's depth, where git prints an error
 *   instead of a name
 */
export function currentBranch(repository: Repository): string {
  if (symrefTarget(repository, HEAD_FILE) === undefined) return DETACHED_BRANCH;

  const target = resolvedSymref(repository, HEAD_FILE);
  if (!target.startsWith(HEADS_PREFIX)) {
    throw new RefError(
      `HEAD (${target}) points outside of refs/heads/, which git names no branch for`,
    );
  }

  return target.slice(HEADS_PREFIX.length);
}

/**
 * The remote's default branch as the harness prints it: the ref `refs/remotes/origin/HEAD`'s symbolic chain ends
 * at, with `refs/remotes/origin/` cut, `main` where no symref stands.
 *
 * @throws {RefError} the chain runs past git's depth, or ends outside the remote's refs, where the cut is unmeasured
 */
export function remoteHeadBranch(repository: Repository): string {
  if (symrefTarget(repository, REMOTE_HEAD_REF) === undefined) return MAIN_BRANCH_DEFAULT;

  const target = resolvedSymref(repository, REMOTE_HEAD_REF);
  if (!target.startsWith(REMOTE_REFS_PREFIX)) {
    throw new RefError(
      `${REMOTE_HEAD_REF} names ${target}, outside ${REMOTE_REFS_PREFIX}, which the reminder's cut is unmeasured for`,
    );
  }

  return target.slice(REMOTE_REFS_PREFIX.length);
}

/** Where a derive reads a workspace: the tree holding its files on this host, the workspace the harness claims as its cwd (the tree itself, or the place a fence shows it at), and the user home. */
export interface RepositoryPlacement {
  readonly tree: string;
  readonly workspace: string;
  readonly userHome: string;
}

/** What a derive read of a tree's repository: the repository git finds at it with HEAD's branch and the configuration it runs under; none where no repository holds the tree; or the state the readers refuse by name. */
export type RepositoryReading =
  | {
      readonly kind: "read";
      readonly repository: Repository;
      readonly branch: string | undefined;
      readonly configuration: GitConfiguration;
    }
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly state: string };

// Where the harness's own git sees the tree's repository: under a fence showing the tree at the claimed workspace,
// the claim and its `.git`; on the host itself (the workspace the tree), the real places the reader found. A tree
// below its repository's top, or a repository whose git directory stands elsewhere (a linked worktree's, a
// gitfile's), the fence does not carry.
function claimOf(
  placement: RepositoryPlacement,
  repository: Repository,
): ClaimedRepository | undefined {
  if (placement.workspace === placement.tree) return undefined;
  if (realpathSync.native(placement.tree) !== repository.top) {
    throw new ConfigError(
      `${placement.tree} sits below its repository's top ${repository.top}, which a fence showing the tree at ${placement.workspace} does not carry`,
    );
  }
  if (repository.own !== join(repository.top, GIT_ENTRY)) {
    throw new ConfigError(
      `${placement.tree} keeps its git directory outside the tree, which a fence showing the tree at ${placement.workspace} does not carry`,
    );
  }

  const workTree = resolve(placement.workspace);

  return { workTree, gitDirectory: join(workTree, GIT_ENTRY) };
}

// A path setting naming a file under the claimed workspace (an include, the excludes or attributes file) is a file
// the harness's git finds in the laid tree where this reader looks on the host: refused by name, since the two may
// differ; an absolute path is compared resolved, as the claim is.
function refusePathsUnderClaim(
  configuration: GitConfiguration,
  claim: ClaimedRepository | undefined,
): void {
  if (claim === undefined) return;

  const inside = configuration.entries.find(
    (entry) =>
      namesHomeFile(entry) &&
      entry.value.startsWith("/") &&
      within(claim.workTree, resolve(entry.value)),
  );
  if (inside !== undefined) {
    const key = inside.section === "core" ? `core.${inside.name}` : "an include";
    throw new ConfigError(
      `${key} names a file under the claimed workspace ${claim.workTree}, which this reader reads on the host`,
    );
  }
}

// The refusal a reftable repository reads as (`keepsReftable`), none for one the readers read.
function reftableRefusal(
  repository: Repository,
): Extract<RepositoryReading, { kind: "refused" }> | undefined {
  if (!keepsReftable(repository)) return undefined;

  return {
    kind: "refused",
    state: "the repository keeps its refs in reftable files, which the readers do not read",
  };
}

/**
 * `repository` with the configuration its git runs under `userHome`, read as one step by every derive, a
 * conditional include judged where the harness's git sees the tree (`claim`, the claimed workspace under a fence;
 * none on the host itself): refused by name where the refs are reftable files, HEAD's chain is one the reader
 * cannot follow, the configuration is one git's grammar refuses, names a file under the claim, or holds an
 * include the reader cannot judge.
 */
export function repositoryReading(
  repository: Repository,
  userHome: string,
  claim: ClaimedRepository | undefined,
): Exclude<RepositoryReading, { kind: "none" }> {
  const reftable = reftableRefusal(repository);
  if (reftable !== undefined) return reftable;
  try {
    const branch = headBranch(repository);
    const configuration = gitConfiguration(repository, userHome, branch, SYSTEM_FILES, claim);
    refusePathsUnderClaim(configuration, claim);

    return { kind: "read", repository, branch, configuration };
  } catch (error) {
    if (error instanceof ConfigError || error instanceof RefError) {
      return { kind: "refused", state: error.message };
    }
    throw error;
  }
}

/**
 * The repository holding `placement`'s tree with the configuration its git runs under (`repositoryReading`):
 * none where no repository holds the tree; refused by name as that reading refuses, or where the git directory
 * stands outside a tree a fence shows elsewhere.
 */
export function configuredRepository(placement: RepositoryPlacement): RepositoryReading {
  const repository = repositoryAt(placement.tree);
  if (repository === undefined) return { kind: "none" };
  // The refs' storage is refused before the claim's shape, so a relocated reftable checkout names that first.
  const reftable = reftableRefusal(repository);
  if (reftable !== undefined) return reftable;
  let claim: ClaimedRepository | undefined;
  try {
    claim = claimOf(placement, repository);
  } catch (error) {
    if (error instanceof ConfigError) return { kind: "refused", state: error.message };
    throw error;
  }

  return repositoryReading(repository, placement.userHome, claim);
}
