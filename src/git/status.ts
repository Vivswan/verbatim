// The work tree against the index and HEAD, rendered as `git status --short --ignore-submodules=dirty` prints it
// (wt-status.c, dir.c, quote.c, diffcore-rename.c): the tracked entries from HEAD's tree, the index's entries, and
// isomorphic-git's status matrix for the work tree's content; the renames git pairs without a similarity to compute;
// the untracked entries from a walk of the tree under git's own ignore rules (exclude.ts) and directory rules, which
// the library reads otherwise (letter case folded, the common directory's exclude file unread under a linked
// worktree, a nested repository walked into). A state git renders from more than these tell (a rename by
// similarity, a type change, a flag the reader cannot honour, a line ending git converts) is named and left to a
// refusal: a composed line that git would print otherwise is a wrong request, a refusal never is.

import {
  accessSync,
  constants,
  type Dirent,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { join } from "node:path";
import git, { Errors } from "isomorphic-git";
import { asciiFolded } from "../shared/fs.ts";
import {
  binarySpelled,
  booleanOf,
  type ConfigEntry,
  ConfigError,
  expandedPath,
  type GitConfiguration,
  integerOf,
  isKey,
  LARGEST_INT,
  lastValue,
  localFilters,
  maybeBoolean,
} from "./config.ts";
import {
  directoriesAbove,
  ExcludeRefusal,
  ExcludeRules,
  type PatternList,
  patternList,
} from "./exclude.ts";
import { hasAlternates } from "./history.ts";
import {
  type IndexEntry,
  IndexError,
  indexEntriesOf,
  refuseUnreadPackIndexes,
  repositoryFs,
} from "./layout.ts";
import {
  gitDirectoryRootedAt,
  headOid,
  headTarget,
  nestedRepositoryAt,
  objectFormat,
  RefError,
  type Repository,
  repositoryRootedAt,
} from "./repository.ts";

const GIT_ENTRY = ".git";
const GITLINK_MODE = 0o160000;
const SYMLINK_MODE = 0o120000;
const FILE_TYPE_MASK = 0o170000;
const REGULAR_FILE = 0o100000;
// git keeps one executable bit of a file, the owner's (create_ce_mode).
const OWNER_EXECUTABLE = 0o100;
const UNTRACKED = "??";
const BRANCH_HEADER = "## ";
const NO_COMMITS_HEADER = "## No commits yet on ";
const DETACHED_HEADER = "## HEAD (no branch)";
const HEADS_PREFIX = "refs/heads/";
// git's default global excludes and attributes files, under the configuration home the fence points at the user home.
const DEFAULT_EXCLUDES_FILE = join(".config", "git", "ignore");
const DEFAULT_ATTRIBUTES_FILE = join(".config", "git", "attributes");
const ATTRIBUTES_FILE = ".gitattributes";
const INFO_ATTRIBUTES = join("info", "attributes");
const INFO_EXCLUDE = join("info", "exclude");
const IGNORE_FILE = ".gitignore";
const CARRIAGE_RETURN = 0x0d;
const IDENT_KEYWORD = "$Id";
const BYTE_ORDER_MARK = Buffer.from([0xef, 0xbb, 0xbf]);
// The attributes that change what git compares a work tree file to (convert.c): a filter, end-of-line
// normalization, keyword expansion, a work tree encoding.
const FILTER_ATTRIBUTE = /^filter=(.+)$/;
const ENCODING_ATTRIBUTE = "working-tree-encoding=";
const NORMALIZING_ATTRIBUTES = new Set(["text", "crlf", "ident"]);
const NORMALIZING_PREFIXES = ["text=", "eol=", "crlf="];
// core.checkStat's values: under `minimal` git trusts fewer stat fields than the library compares; anything else
// than the two git refuses.
const MINIMAL_STAT = "minimal";
const CHECK_STAT_VALUES = new Set(["default", MINIMAL_STAT]);
const INDEX_FILE = "index";
// The stat data git stores in the index as 32-bit words.
const WORD = 2 ** 32;
// The keys `git status` alone reads, whose refused values fail the status and nothing else (git_status_config):
// the booleans, the integers, the one that is either, and the colors of its own section.
const STATUS_BOOLEANS = [
  "status.branch",
  "status.short",
  "status.aheadBehind",
  "status.showStash",
  "status.displayCommentPrefix",
  "status.relativePaths",
];
const STATUS_INTEGERS = ["status.renameLimit"];
const STATUS_BOOLEAN_OR_INTEGER = "status.submoduleSummary";
const COLOR_SECTION = "color";
const STATUS_COLOR_SUBSECTION = "status";
// A color setting's words (color.c): a mode word for the section's own key, else up to two colors (a name, a
// bright name, a number to 255, a hex triplet) and any attributes, each perhaps negated, or `reset` alone.
const COLOR_MODES = new Set(["always", "never", "auto"]);
const COLOR_NAMES = new Set([
  "normal",
  "default",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
]);
const UNBRIGHT_NAMES = new Set(["normal", "default"]);
const BRIGHT_PREFIX = "bright";
const COLOR_ATTRIBUTES = new Set(["bold", "dim", "ul", "blink", "reverse", "italic", "strike"]);
// A color number as strtol reads it (a sign allowed), -1 the terminal's default, 255 the last.
const COLOR_NUMBER = /^[+-]?[0-9]+$/;
const SMALLEST_COLOR_NUMBER = -1;
const COLOR_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const LARGEST_COLOR_NUMBER = 255;
const MOST_COLORS = 2;
const RESET_WORD = "reset";
// The color slots `git status` parses (wt-status.c); any other name under color.status is passed over.
const STATUS_COLOR_SLOTS = new Set([
  "header",
  "added",
  "updated",
  "changed",
  "untracked",
  "branch",
  "nobranch",
  "localbranch",
  "remotebranch",
  "unmerged",
]);
// A pattern file past this many bytes (with a line end added) git warns of and reads no rules from.
const LARGEST_RULE_FILE = 100 * 1024 * 1024;
// The failures of an lstat other than absence that git reports on its error stream and passes the path over
// (check_removed): a link looping on itself in the path, a directory above it that may not be searched.
const UNREACHED_CODES = new Set(["ELOOP", "EACCES"]);
// What git prints for a pipe or a socket in a tracked file's place: its stat compare sees another type.
const OTHER_TYPE_LETTER = "M";
const COPIES_WORDS = new Set(["copies", "copy"]);
const UNTRACKED_MODES = new Set(["normal", "all", "no"]);
const AUTOCRLF_INPUT = "input";
// The modes git gives a work tree entry in a diff (create_ce_mode): a regular file by the owner's executable bit,
// a link and a gitlink by their type alone.
const PLAIN_FILE_MODE = 0o100644;
const EXECUTABLE_FILE_MODE = 0o100755;
// The bytes quote_c_style escapes by a letter; the rest of the control range and, under core.quotePath, every
// byte past ASCII go as three octal digits; a space asks for the quotes alone.
const LETTER_ESCAPES: Readonly<Record<number, string>> = {
  7: "\\a",
  8: "\\b",
  9: "\\t",
  10: "\\n",
  11: "\\v",
  12: "\\f",
  13: "\\r",
  34: '\\"',
  92: "\\\\",
};
const SPACE = 0x20;
const DELETE = 0x7f;
const ASCII_LIMIT = 0x80;
const QUOTE = 0x22;
const ABSENT_CODES = new Set(["ENOENT", "ENOTDIR"]);
const COMMENT = "#";
const REPLACEMENT_CHARACTER = "\uFFFD";
// diffcore-rename's exact pass weighs this many identical candidates for one path and no more.
const IDENTICAL_CANDIDATES_WEIGHED = 100;

/** What the reading came to: the lines git would print (none for a clean tree), a status git refuses outright, or a state this reader cannot render as git would. */
export type StatusOutcome =
  | { readonly kind: "lines"; readonly lines: readonly string[] }
  | { readonly kind: "unavailable" }
  | { readonly kind: "refused"; readonly state: string };

/** One entry git prints: its two status letters and the path as spelled in the repository; a rename names the path it came from too. */
type Change =
  | { readonly kind: "path"; readonly code: string; readonly path: string }
  | {
      readonly kind: "rename";
      readonly code: string;
      readonly path: string;
      readonly from: string;
    };

/** A row of isomorphic-git's status matrix. */
type Row = readonly [path: string, head: number, workdir: number, stage: number];

/** A blob or gitlink on one side of a diff: its mode and its object id. */
interface Blob {
  readonly mode: number;
  readonly oid: string;
}

/** What HEAD gives the matrix: the ref or object the library walks, none on an unborn branch. */
type HeadRef = string | undefined;

/** The tracked side of a status as read so far: the index's entries by path, the changes composed, and the settings. */
interface TrackedState {
  readonly index: ReadonlyMap<string, IndexEntry>;
  readonly changes: readonly Change[];
  readonly settings: StatusSettings;
}

/** How the reading is configured: the keys of core, status, and sparse git reads for a short status. */
interface StatusSettings {
  readonly fileMode: boolean;
  readonly quotePath: boolean;
  readonly ignoreCase: boolean;
  readonly untracked: "normal" | "all" | "no";
  readonly renames: "off" | "on" | "copies";
  readonly branchHeader: boolean;
  /** core.sparseCheckout: a skip-worktree entry whose file stands is compared all the same, as git clears the bit. */
  readonly sparseCheckout: boolean;
  /** sparse.expectFilesOutsideOfPatterns, under which that clearing is unmeasured. */
  readonly expectOutside: boolean;
  /** core.trustctime: whether the change time counts among the stat fields git trusts. */
  readonly trustCtime: boolean;
}

/** The tracked state the untracked walk reads against: the index's paths, the directories above them, and the gitlinks among them, each key folded under core.ignoreCase. */
interface Tracked {
  readonly paths: ReadonlySet<string>;
  /** The paths as spelled, for the last check git makes on a directory entry (index_name_is_other, exact). */
  readonly spelledPaths: ReadonlySet<string>;
  readonly directories: ReadonlySet<string>;
  readonly gitlinks: ReadonlySet<string>;
  readonly key: (path: string) => string;
}

/** The two sides of one column's diff for rename detection: the blobs of the deleted paths and of the added ones, and the added paths at which a checked-out repository stands (whose letter git's rename pass turns into a change beside any deletion). */
interface RenameSides {
  readonly column: 0 | 1;
  readonly deleted: ReadonlyMap<string, Blob>;
  readonly added: ReadonlyMap<string, Blob>;
  readonly checkedOut: ReadonlySet<string>;
}

/**
 * The bytes of a rule file git reads from the index where the work tree lacks it, by the file's path under the
 * tree: a `.gitignore` under skip-worktree (read_skip_worktree_file_from_index), a `.gitattributes` the index holds
 * at all (attr.c's check-in direction).
 */
type IndexedRules = ReadonlyMap<string, Buffer>;

/** A state the reader cannot render as git would. */
class StatusRefusal extends Error {
  constructor(state: string) {
    super(state);
    this.name = "StatusRefusal";
  }
}

/** A status git refuses outright. */
class StatusUnavailable extends Error {
  constructor() {
    super("unavailable");
    this.name = "StatusUnavailable";
  }
}

function typeOf(mode: number): number {
  return mode & FILE_TYPE_MASK;
}

// Whether a mode has the owner's executable bit, the one git keeps of a regular file.
function executable(mode: number): boolean {
  return (mode & OWNER_EXECUTABLE) !== 0;
}

// Paths in the order git's string lists keep them: by their bytes.
function byBytes(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

// What stands at `path` in the work tree: its lstat, or nothing where no entry is there, a path under a file
// included (git reads both as a removal).
function statOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && ABSENT_CODES.has(String(error.code))) {
      return undefined;
    }

    throw error;
  }
}

// What stands at `path` with a link followed, as git opens a file outside the tree; nothing where nothing does.
function followedStatOf(path: string): Stats | undefined {
  try {
    return statSync(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && ABSENT_CODES.has(String(error.code))) {
      return undefined;
    }

    throw error;
  }
}

// What stands at `path` (a link followed where `followed`), or the marker for a path whose stat fails other than
// by absence, which git reports and passes over.
const UNREACHED = Symbol("unreached");
function statOrUnreached(path: string, followed = false): Stats | undefined | typeof UNREACHED {
  try {
    return followed ? followedStatOf(path) : statOf(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && UNREACHED_CODES.has(String(error.code))) {
      return UNREACHED;
    }
    throw error;
  }
}

// The bytes of a rule file. One of the tree's own (`noFollow`: a `.gitignore`, a `.gitattributes`) is opened
// without following a link, and where that fails or the file is absent, the index's bytes stand in where `indexed`
// holds them; a directory under the name reads as no rules, as git reads none from it, and so does one that may
// not be read or is no regular file. A file outside the tree that a setting names and that is absent or unreadable
// is none; a directory there reads as git reads it (`directoryAs`): the exclude file leaves the status unavailable,
// as git refuses it, the attributes file reads as none. A path git cannot stat (a link looping on itself in it, a
// directory above that may not be searched) fails git's open as an unreadable file does: the index stands in for
// one of the tree's own, one outside reads as none.
function ruleBytes(
  path: string,
  noFollow: boolean,
  indexed?: Buffer,
  directoryAs: "none" | "unavailable" = noFollow ? "none" : "unavailable",
): Buffer | undefined {
  const standing = statOrUnreached(path, !noFollow);
  if (standing === UNREACHED) return noFollow ? indexed : undefined;
  if (noFollow && standing?.isSymbolicLink() === true) return indexed;
  // A pipe or a socket is never opened (a read would block); git reads no rules from one.
  if (standing !== undefined && !standing.isFile() && !standing.isDirectory()) return undefined;
  try {
    const bytes = readFileSync(path);

    // git warns of a pattern file past its size cap and reads no rules from it.
    return bytes.length + 1 > LARGEST_RULE_FILE ? undefined : bytes;
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";

    return unreadRuleBytes(code, directoryAs, indexed);
  }
}

// What a rule file that could not be read gives: the index's bytes where it is absent or may not be read (git
// warns and passes over, the index standing in where it can), none for a directory read as none, else the status
// is unavailable, as git refuses it.
function unreadRuleBytes(
  code: string,
  directoryAs: "none" | "unavailable",
  indexed: Buffer | undefined,
): Buffer | undefined {
  if (ABSENT_CODES.has(code) || code === "EACCES") return indexed;
  if (code === "EISDIR" && directoryAs === "none") return undefined;

  throw new StatusUnavailable();
}

// Whether the reader may open `path` for reading (access R_OK).
function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);

    return true;
  } catch {
    return false;
  }
}

// The rule files git reads from the index where the work tree lacks them: a `.gitignore` entry under skip-worktree
// and any `.gitattributes` entry, each whose file is gone, is a link (which git opens without following), or may
// not be read, by its path with its blob's bytes.
async function indexedRules(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  entries: readonly IndexEntry[],
): Promise<IndexedRules> {
  const indexed = new Map<string, Buffer>();
  for (const entry of entries) {
    const name = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const falls =
      (name === IGNORE_FILE && entry.skipWorktree) ||
      (name === ATTRIBUTES_FILE && typeOf(entry.mode) === REGULAR_FILE);
    if (!falls) continue;
    // A path git cannot reach (a link looping on itself above it) fails its open as an absent file does.
    const standing = statOrUnreached(join(repository.top, entry.path));
    if (
      standing !== UNREACHED &&
      standing !== undefined &&
      !standing.isSymbolicLink() &&
      readable(join(repository.top, entry.path))
    ) {
      continue;
    }
    const { blob } = await git.readBlob({ fs, gitdir: repository.own, oid: entry.oid, cache: {} });
    indexed.set(entry.path, Buffer.from(blob));
  }

  return indexed;
}

// A path a configuration names, `~/` under the user home, a relative one under the tree's top, where git's working
// directory is, as the filesystem places it; nothing where nothing stands there.
function namedPath(path: string, repository: Repository, userHome: string): string | undefined {
  return expandedPath(path, repository.top, userHome);
}

// One rename setting's value as git_config_rename reads it: copies, or a boolean; nothing for one git refuses.
function renameModeOf(entry: ConfigEntry): StatusSettings["renames"] | undefined {
  if (COPIES_WORDS.has(entry.value.toLowerCase())) return "copies";
  const on = maybeBoolean(entry);
  if (on === undefined) return undefined;

  return on ? "on" : "off";
}

// How git reads the rename setting (git_status_config): `status.renames`, its last entry, over `diff.renames`, whose
// first entry git keeps (it takes the key once); on with neither. Every `status.renames` entry is read on the way,
// one git refuses failing the status alone; a `diff.renames` git refuses fails every command that reads it.
function renamesOf(entries: readonly ConfigEntry[]): StatusSettings["renames"] {
  const status = entries.filter((entry) => isKey(entry, "status.renames")).map(renameModeOf);
  if (status.some((mode) => mode === undefined)) throw new StatusUnavailable();
  const last = status.at(-1);
  if (last !== undefined) return last;

  const diff = entries.find((entry) => isKey(entry, "diff.renames"));
  if (diff === undefined) return "on";
  const mode = renameModeOf(diff);
  if (mode === undefined) {
    throw new ConfigError(
      `diff.renames is ${JSON.stringify(diff.value)}, which git reads as no boolean`,
    );
  }

  return mode;
}

// One `status.showUntrackedFiles` value as parse_untracked_setting_name reads it: a boolean as normal or no, else
// one of its three words spelled exactly; nothing for a value git refuses.
function untrackedModeOf(entry: ConfigEntry): StatusSettings["untracked"] | undefined {
  if (binarySpelled(entry.value)) {
    throw new ConfigError(
      `status.showUntrackedFiles is ${JSON.stringify(entry.value)}, a binary spelling the platform's C library decides`,
    );
  }
  const asBoolean = maybeBoolean(entry);
  if (asBoolean !== undefined) return asBoolean ? "normal" : "no";

  return UNTRACKED_MODES.has(entry.value)
    ? (entry.value as StatusSettings["untracked"])
    : undefined;
}

// How git reads `status.showUntrackedFiles`: the last entry decides, but every entry is read on the way, so one git
// refuses anywhere leaves the status unavailable.
function untrackedOf(entries: readonly ConfigEntry[]): StatusSettings["untracked"] {
  const modes = entries
    .filter((entry) => isKey(entry, "status.showUntrackedFiles"))
    .map(untrackedModeOf);
  if (modes.some((mode) => mode === undefined)) throw new StatusUnavailable();

  return modes.at(-1) ?? "normal";
}

// Whether a core.autocrlf entry turns conversion on (`input` or a true boolean); a value git reads as no boolean
// fails every command, as git_config_bool dies.
function autocrlfOn(entry: ConfigEntry): boolean {
  if (entry.value.toLowerCase() === AUTOCRLF_INPUT) return true;
  const on = maybeBoolean(entry);
  if (on === undefined) {
    throw new ConfigError(
      `core.autocrlf is ${JSON.stringify(entry.value)}, which git reads as no boolean`,
    );
  }

  return on;
}

// core.autocrlf on is refused where git reads it on (git then converts a file's line endings by its attributes
// and content) and where the repository's own file alone says so (the library reads that file and converts every
// file by it, whatever a worktree's or user's override says), since either leaves the matrix comparing other
// bytes than git compares. Every entry is read on the way, as git reads each.
function refuseAutocrlf(configuration: GitConfiguration): void {
  const effective = configuration.entries.filter((entry) => isKey(entry, "core.autocrlf"));
  const local = configuration.local.filter((entry) => isKey(entry, "core.autocrlf"));
  const read = [...effective, ...local].map(autocrlfOn);
  if (read[effective.length - 1] === true || read[read.length - 1] === true) {
    throw new StatusRefusal(
      "core.autocrlf is on, under which git converts line endings by attributes and content the status matrix does not weigh",
    );
  }
}

// Whether one word of a color value names a color (color_parse): a name, `bright` before one of the eight, a
// number from -1 to 255 as strtol reads it, a hex triplet; the names in lower case alone.
function colorWord(word: string): boolean {
  // A color's name is read in any letter case (strncasecmp), an attribute's exactly (memcmp).
  const lowered = word.toLowerCase();
  if (COLOR_NAMES.has(lowered)) return true;
  if (lowered.startsWith(BRIGHT_PREFIX)) {
    const name = lowered.slice(BRIGHT_PREFIX.length);

    return COLOR_NAMES.has(name) && !UNBRIGHT_NAMES.has(name);
  }
  if (COLOR_NUMBER.test(word)) {
    const number = Number(word);

    return number >= SMALLEST_COLOR_NUMBER && number <= LARGEST_COLOR_NUMBER;
  }

  return COLOR_HEX.test(word);
}

// A color value as color_parse reads it: words apart by whitespace, `reset` in any letter case anywhere, up to two
// colors (their names in any letter case), and any attributes (lower case), each attribute perhaps under `no` or
// `no-`.
function colorRead(value: string): boolean {
  const words = value
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  let colors = 0;
  for (const word of words) {
    if (word.toLowerCase() === RESET_WORD) continue;
    if (COLOR_ATTRIBUTES.has(word.replace(/^no-?/, ""))) continue;
    if (!colorWord(word)) return false;
    colors += 1;
  }

  return colors <= MOST_COLORS;
}

// Whether an integer entry is one git reads (git_config_int): an integer in git's grammar within its int range.
function integerRead(entry: ConfigEntry): boolean {
  return (
    !entry.bare && !binarySpelled(entry.value) && integerOf(entry.value, LARGEST_INT) !== undefined
  );
}

// Whether a color mode key (color.ui, color.status) reads: a boolean, or one of the three mode words.
function colorModeRead(entry: ConfigEntry): boolean {
  return maybeBoolean(entry) !== undefined || COLOR_MODES.has(entry.value.toLowerCase());
}

// Whether one entry of the settings `git status` alone reads is one git refuses (git_status_config); a binary
// integer spelling of one is the platform's to decide, refused by name.
function statusSettingRefused(entry: ConfigEntry): boolean {
  const numbered =
    STATUS_BOOLEANS.some((key) => isKey(entry, key)) ||
    STATUS_INTEGERS.some((key) => isKey(entry, key)) ||
    isKey(entry, STATUS_BOOLEAN_OR_INTEGER) ||
    isKey(entry, "status.renames");
  if (numbered && binarySpelled(entry.value)) {
    throw new ConfigError(
      `${entry.section}.${entry.name} is ${JSON.stringify(entry.value)}, a binary spelling the platform's C library decides`,
    );
  }
  if (STATUS_BOOLEANS.some((key) => isKey(entry, key))) return maybeBoolean(entry) === undefined;
  if (STATUS_INTEGERS.some((key) => isKey(entry, key))) return !integerRead(entry);
  if (isKey(entry, STATUS_BOOLEAN_OR_INTEGER)) {
    return maybeBoolean(entry) === undefined && !integerRead(entry);
  }

  return colorSettingRefused(entry);
}

// Whether a color entry of the status's own is one git refuses: the section's mode key, or one of the slots it
// parses (another name under color.status is passed over).
function colorSettingRefused(entry: ConfigEntry): boolean {
  if (entry.section !== COLOR_SECTION) return false;
  if (entry.subsection === undefined) {
    return entry.name === STATUS_COLOR_SUBSECTION && !colorModeRead(entry);
  }

  // A slot with no value fails the status (`missing value`), as a value git cannot parse does.
  return (
    entry.subsection === STATUS_COLOR_SUBSECTION &&
    STATUS_COLOR_SLOTS.has(entry.name) &&
    (entry.bare || !colorRead(entry.value))
  );
}

// The settings `git status` alone reads, each entry validated as git validates it on the way: a refused one fails
// the status and nothing else, so the harness prints `(unavailable)` with the branch and the commits still read.
function refuseStatusSettings(entries: readonly ConfigEntry[]): void {
  if (entries.some(statusSettingRefused)) throw new StatusUnavailable();
}

// The settings every git command reads, each entry validated as git validates it on the way: a refused one fails
// every command, so the whole reminder is unmeasured (a ConfigError, refused by name).
function refuseCommandSettings(entries: readonly ConfigEntry[]): void {
  for (const entry of entries) {
    if (isKey(entry, "core.checkStat") && !CHECK_STAT_VALUES.has(entry.value.toLowerCase())) {
      throw new ConfigError(`core.checkStat is ${JSON.stringify(entry.value)}, which git refuses`);
    }
    if (isKey(entry, "diff.renames") && renameModeOf(entry) === undefined) {
      throw new ConfigError(
        `diff.renames is ${JSON.stringify(entry.value)}, which git reads as no boolean`,
      );
    }
    if (isKey(entry, "color.ui") && !colorModeRead(entry)) {
      throw new ConfigError(`color.ui is ${JSON.stringify(entry.value)}, which git refuses`);
    }
  }
}

// The configuration a short status reads, each key as git reads it: a core key git refuses fails every command
// (a ConfigError, refused by name), a status key the status alone; `core.checkStat=minimal` is refused (git
// trusts the size and the time alone there, the library every field, so an edit git misses the matrix sees).
function settingsOf(configuration: GitConfiguration): StatusSettings {
  const entries = configuration.entries;
  refuseCommandSettings(entries);
  refuseAutocrlf(configuration);
  refuseStatusSettings(entries);
  if (lastValue(entries, "core.checkStat")?.toLowerCase() === MINIMAL_STAT) {
    throw new StatusRefusal(
      "core.checkStat is minimal, under which git trusts a file's size and time where the matrix reads its content",
    );
  }

  return {
    fileMode: booleanOf(entries, "core.fileMode", true),
    quotePath: booleanOf(entries, "core.quotePath", true),
    ignoreCase: booleanOf(entries, "core.ignoreCase", false),
    untracked: untrackedOf(entries),
    renames: renamesOf(entries),
    branchHeader: booleanOf(entries, "status.branch", false),
    sparseCheckout: booleanOf(entries, "core.sparseCheckout", false),
    expectOutside: booleanOf(entries, "sparse.expectFilesOutsideOfPatterns", false),
    trustCtime: booleanOf(entries, "core.trustctime", true),
  };
}

// The path as quote_path prints it under QUOTE_PATH_QUOTE_SP: as it is where no byte needs quoting and no space
// stands in it, else inside double quotes with each such byte escaped, a byte past ASCII by its octal digits under
// core.quotePath and as itself otherwise.
function quoted(path: string, quotePath: boolean): string {
  const out: number[] = [];
  let needed = false;
  for (const byte of Buffer.from(path, "utf8")) {
    const letter = LETTER_ESCAPES[byte];
    if (letter !== undefined) {
      out.push(...Buffer.from(letter, "latin1"));
      needed = true;
    } else if (byte < SPACE || byte === DELETE || (byte >= ASCII_LIMIT && quotePath)) {
      out.push(...Buffer.from(`\\${byte.toString(8).padStart(3, "0")}`, "latin1"));
      needed = true;
    } else {
      if (byte === SPACE) needed = true;
      out.push(byte);
    }
  }
  if (!needed) return path;

  return Buffer.from([QUOTE, ...out, QUOTE]).toString("utf8");
}

// A change's path as the line carries it: a rename's source, an arrow, then the path; the path alone otherwise.
function renderedPath(change: Change, quotePath: boolean): string {
  const path = quoted(change.path, quotePath);

  return change.kind === "rename" ? `${quoted(change.from, quotePath)} -> ${path}` : path;
}

// The last value of a path setting git reads with git_config_pathname: nothing where no entry stands, refused by
// name where the last entry has no value (git fails every command with `missing value`).
function valuedPath(entries: readonly ConfigEntry[], key: string): string | undefined {
  const entry = entries.findLast((candidate) => isKey(candidate, key));
  if (entry?.bare === true) {
    throw new ConfigError(`${key} has no value, which git refuses`);
  }

  return entry?.value;
}

// The rules git consults for a path (gitignore(5), setup_standard_excludes): the `.gitignore` of each directory
// under the tree, read without following a link, then the repository's info/exclude, then the user's excludes
// file, under core.ignoreCase.
function excludeRules(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
  ignoreCase: boolean,
  indexed: IndexedRules,
): ExcludeRules {
  // An empty core.excludesFile names no file, the default included, as git reads it (the path is set and absent);
  // one with no value at all fails every command (`missing value`).
  const named = valuedPath(configuration.entries, "core.excludesFile");
  const files = [join(repository.common, INFO_EXCLUDE)];
  if (named === undefined) files.push(join(userHome, DEFAULT_EXCLUDES_FILE));
  else if (named !== "") {
    const placed = namedPath(named, repository, userHome);
    if (placed !== undefined) files.push(placed);
  }
  const beyondTree = files.flatMap((file) => {
    const bytes = ruleBytes(file, false);

    return bytes === undefined ? [] : [patternList(bytes, "", ignoreCase, file)];
  });
  const inTree = new Map<string, PatternList | undefined>();

  return new ExcludeRules({
    perDirectory(directory) {
      if (!inTree.has(directory)) {
        const relative = directory === "" ? IGNORE_FILE : `${directory}/${IGNORE_FILE}`;
        const file = join(repository.top, relative);
        const bytes = ruleBytes(file, true, indexed.get(relative));
        inTree.set(
          directory,
          bytes === undefined ? undefined : patternList(bytes, directory, ignoreCase, file),
        );
      }

      return inTree.get(directory);
    },
    beyondTree,
  });
}

// The directory's entries by their bytes, each with whether it is a directory: a `.git` entry passed over at any
// depth, letter case aside under core.ignoreCase, as git passes it (treat_path), and so is an entry that is no
// file, link, or directory (a pipe, a socket); one gone between the listing and its stat is left out, as git
// leaves it. A name outside UTF-8 (one node decodes with the replacement character) is refused: git prints its
// bytes, which a string cannot carry.
function listed(
  top: string,
  directory: string,
  ignoreCase: boolean,
): { name: string; isDirectory: boolean }[] {
  let entries: Dirent[];
  try {
    entries = readdirSync(join(top, directory), { withFileTypes: true });
  } catch (error) {
    // A directory the reader may not open git warns of and passes over.
    if (error instanceof Error && "code" in error && error.code === "EACCES") return [];
    throw error;
  }

  return entries
    .filter((entry) => entry.isFile() || entry.isSymbolicLink() || entry.isDirectory())
    .map((entry) => {
      if (entry.name.includes(REPLACEMENT_CHARACTER)) {
        throw new StatusRefusal(
          `${directory === "" ? "" : `${directory}/`}${entry.name} is a name outside UTF-8, whose bytes git prints and this reader cannot carry`,
        );
      }

      return { name: entry.name, isDirectory: entry.isDirectory() };
    })
    .filter((entry) => (ignoreCase ? asciiFolded(entry.name) : entry.name) !== GIT_ENTRY)
    .sort((left, right) => byBytes(left.name, right.name));
}

// What git shows of a directory no index entry sits under (dir.c treat_directory): nothing where it is excluded;
// the directory itself where a repository of its own stands at it (never walked into, under `all` too); under
// `normal`, the directory itself where it holds an untracked entry at any depth, nothing where it holds none;
// under `all`, each file under it.
function untrackedBelow(walk: Walk, directory: string): string[] {
  const { repository, rules, all, ignoreCase } = walk;
  if (rules.excluded(directory, true)) return [];
  if (nestedRepositoryAt(join(repository.top, directory), repository.own)) return [`${directory}/`];

  const entries: string[] = [];
  for (const entry of listed(repository.top, directory, ignoreCase)) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory) {
      entries.push(...untrackedBelow(walk, path));
    } else if (!rules.excluded(path, false)) {
      entries.push(path);
    }
    if (!all && entries.length > 0) return [`${directory}/`];
  }

  return entries;
}

/** What the untracked walk carries: the repository, the index's state, the ignore rules, the mode and letter-case setting, and the entries found. */
interface Walk {
  readonly repository: Repository;
  readonly tracked: Tracked;
  readonly rules: ExcludeRules;
  readonly all: boolean;
  readonly ignoreCase: boolean;
  readonly into: string[];
}

// One entry of the walk from the top (treat_path, then wt-status's index_name_is_other): a file the index names,
// letter case folded under core.ignoreCase, is passed over (git compares it), and so is a gitlink (git shows it
// elsewhere); a directory is judged by its spelling alone: one standing where the index has a file of that
// spelling is dropped, its own files listed under `all` (a repository of its own there is dropped too), one the
// index has entries under is walked into, any other is read as `untrackedBelow` has it; a file no rule excludes
// is listed.
function untrackedAt(
  walk: Walk,
  directory: string,
  entry: { name: string; isDirectory: boolean },
): void {
  const { repository, tracked, rules, all, ignoreCase, into } = walk;
  const path = directory === "" ? entry.name : `${directory}/${entry.name}`;
  const key = tracked.key(path);
  if (tracked.gitlinks.has(key)) return;
  if (!entry.isDirectory) {
    if (!tracked.paths.has(key) && !rules.excluded(path, false)) into.push(path);
    return;
  }
  if (tracked.spelledPaths.has(path)) {
    if (all && !nestedRepositoryAt(join(repository.top, path), repository.own)) {
      into.push(...untrackedBelow(walk, path));
    }
    return;
  }
  if (tracked.directories.has(key)) {
    for (const below of listed(repository.top, path, ignoreCase)) untrackedAt(walk, path, below);
    return;
  }

  into.push(...untrackedBelow(walk, path));
}

// The untracked entries as `git status --short` lists them (dir.c): the walk from the top, each entry as
// `untrackedAt` has it, in byte order.
function untrackedEntries(
  repository: Repository,
  tracked: Tracked,
  rules: ExcludeRules,
  all: boolean,
  ignoreCase: boolean,
): string[] {
  const walk: Walk = { repository, tracked, rules, all, ignoreCase, into: [] };
  for (const entry of listed(repository.top, "", ignoreCase)) untrackedAt(walk, "", entry);

  return walk.into.sort(byBytes);
}

// Whether the work tree's mode of `path` differs from the index entry's as git tells it: the owner's executable bit
// of two regular files under core.fileMode; a type change (a file where a link was, or the reverse) is refused.
function worktreeModeChanged(
  top: string,
  path: string,
  indexMode: number,
  fileMode: boolean,
): boolean {
  const worktreeMode = statOf(join(top, path))?.mode;
  if (worktreeMode === undefined) return false;

  const types = [typeOf(indexMode), typeOf(worktreeMode)];
  if (types.includes(SYMLINK_MODE) && types[0] !== types[1]) {
    throw new StatusRefusal(`${path} changed type between the index and the work tree`);
  }
  if (!fileMode || types.some((type) => type !== REGULAR_FILE)) return false;

  return executable(indexMode) !== executable(worktreeMode);
}

// HEAD tree's entries by path, blobs and gitlinks, read in one walk without touching content; none on an unborn
// branch; a name the library refuses as unsafe (`...`) is refused by name, since the library reads no tree past it.
async function headEntries(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  head: HeadRef,
): Promise<ReadonlyMap<string, Blob>> {
  const entries = new Map<string, Blob>();
  if (head === undefined) return entries;
  try {
    await walkHead(fs, repository, head, entries);
  } catch (error) {
    if (error instanceof Errors.UnsafeFilepathError) {
      throw new StatusRefusal(
        `${error.data.filepath} is a tree entry the library refuses as unsafe`,
      );
    }
    throw error;
  }

  return entries;
}

// The walk `headEntries` takes.
async function walkHead(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  head: string,
  entries: Map<string, Blob>,
): Promise<void> {
  await git.walk({
    fs,
    dir: repository.top,
    gitdir: repository.own,
    trees: [git.TREE({ ref: head })],
    cache: {},
    map: async (path, [entry]) => {
      if (entry === null || entry === undefined) return undefined;
      const type = await entry.type();
      if (type === "blob" || type === "commit") {
        entries.set(path, { mode: await entry.mode(), oid: await entry.oid() });
      }

      return undefined;
    },
  });
}

// The status matrix over the tracked paths' top-level entries alone, so no untracked tree is walked for it; a
// tree entry the library cannot reach (a name with a backslash, which it reads as a separator) is refused by the
// path it names.
async function matrixOf(
  fs: ReturnType<typeof repositoryFs>,
  repository: Repository,
  head: HeadRef,
  paths: Iterable<string>,
): Promise<ReadonlyMap<string, Row>> {
  const prefixes = [...new Set([...paths].map((path) => path.split("/")[0] as string))];
  if (prefixes.length === 0) return new Map();

  try {
    const rows = (await git.statusMatrix({
      fs,
      dir: repository.top,
      gitdir: repository.own,
      ref: head ?? headTarget(repository).ref,
      filepaths: prefixes,
      refresh: false,
      // The library's own ignore pass is skipped (it refuses a name such as `...`); the untracked walk is this
      // reader's, and only the tracked paths' rows are read.
      ignored: true,
      cache: {},
    })) as Row[];

    return new Map(rows.map((row) => [row[0], row]));
  } catch (error) {
    throw matrixRefusal(error);
  }
}

// What the library's failure over the matrix means: a name with a backslash it reads as a separator or one
// outside UTF-8 it reads with the replacement character (ENOENT), a path under the git directory the reader may
// not read (EACCES; a work tree file it may not read hashes as changed, through the repository's file system), a
// tree entry it refuses as unsafe; any other failure is its own.
function matrixRefusal(error: unknown): unknown {
  const message = error instanceof Error ? error.message : "";
  const unreached = /ENOENT: .*'([^']*)'/.exec(message);
  if (unreached !== null) {
    const name = unreached[1] as string;

    return new StatusRefusal(
      name.includes(REPLACEMENT_CHARACTER)
        ? `${name} is a name outside UTF-8, whose bytes git prints and this reader cannot carry`
        : `${name} is a tree entry the library cannot reach as named`,
    );
  }
  const unreadable = /EACCES: .*'([^']*)'/.exec(message);
  if (unreadable !== null) {
    return new StatusRefusal(`${unreadable[1]} is a path the reader may not read`);
  }
  if (error instanceof Errors.UnsafeFilepathError) {
    return new StatusRefusal(
      `${error.data.filepath} is a tree entry the library refuses as unsafe`,
    );
  }

  return error;
}

// The first column of a tracked path, the index against HEAD (wt-status.c): added, deleted, a changed blob or
// executable bit as modified, an intent-to-add entry as absent from the index (nothing yet, or deleted where HEAD
// holds the path); a type change is refused.
function stagedLetter(head: Blob | undefined, entry: IndexEntry | undefined): string {
  if (entry === undefined || entry.intentToAdd) return head === undefined ? " " : "D";
  if (head === undefined) return "A";
  if (typeOf(head.mode) !== typeOf(entry.mode)) {
    throw new StatusRefusal(`${entry.path} changed type between HEAD and the index`);
  }

  return head.oid !== entry.oid || executable(head.mode) !== executable(entry.mode) ? "M" : " ";
}

// Whether a repository with a commit to point at stands at `directory`, bare or not (check_removed resolves its
// HEAD alone): git then takes the directory for a gitlink in a file's place and prints a change, not a removal.
async function checkedOutAt(directory: string): Promise<boolean> {
  const inner = gitDirectoryRootedAt(directory);
  if (inner === undefined) return false;
  try {
    return headOid(inner) !== undefined;
  } catch {
    return false;
  }
}

// Whether a flag keeps git from the work tree for `entry` (diff-lib.c): assume-unchanged always; skip-worktree
// unless the file stands under a sparse checkout, where git clears the bit and compares (unmeasured under
// sparse.expectFilesOutsideOfPatterns, refused).
function keptFromWorkTree(entry: IndexEntry, present: boolean, settings: StatusSettings): boolean {
  if (entry.assumeValid) return true;
  if (!entry.skipWorktree) return false;
  if (!settings.sparseCheckout || !present) return true;
  if (settings.expectOutside) {
    throw new StatusRefusal(
      `${entry.path} stands under skip-worktree with sparse.expectFilesOutsideOfPatterns on, which the reader does not weigh`,
    );
  }

  return false;
}

// What stands at the entry's path decides before any content compare (diff-lib.c): a directory is a change where a
// repository with a commit stands there (an addition for an intent-to-add entry) and a removal otherwise; an
// intent-to-add entry is added where anything stands and removed where nothing does; a pipe or a socket in a
// file's place is a change, whose stat compare sees another type. Nothing where the content compare is to decide.
async function standingLetter(
  entry: IndexEntry,
  stat: Stats | undefined,
  path: string,
): Promise<string | undefined> {
  if (stat?.isDirectory() === true) {
    const checkedOut = await checkedOutAt(path);
    if (entry.intentToAdd) return checkedOut ? "A" : "D";

    return checkedOut ? "M" : "D";
  }
  if (entry.intentToAdd) return stat === undefined ? "D" : "A";
  if (stat !== undefined && !stat.isFile() && !stat.isSymbolicLink()) return OTHER_TYPE_LETTER;

  return undefined;
}

// The second column of a tracked path, the work tree against the index (diff-lib.c, in git's order): nothing for a
// path the index no longer names (the file, if any, is untracked); nothing under a flag that keeps git from the
// work tree (except a skip-worktree entry whose file stands under a sparse checkout, which git compares, clearing
// the bit; unmeasured under sparse.expectFilesOutsideOfPatterns, refused); removed where a link stands in the
// path's own directories (check_removed); what stands at the path next (`standingLetter`); deleted where the file
// is gone, modified where its content or executable bit differs, a stat git trusts leaving the content unread.
async function worktreeLetter(
  repository: Repository,
  entry: IndexEntry | undefined,
  row: Row | undefined,
  settings: StatusSettings,
): Promise<string> {
  if (entry === undefined) return " ";
  const path = join(repository.top, entry.path);
  const stat = statOrUnreached(path);
  // A path git's lstat fails on other than by absence (a link looping on itself, a directory above it that may
  // not be searched) it reports on its error stream and passes over (check_removed).
  if (stat === UNREACHED) return " ";
  if (keptFromWorkTree(entry, stat !== undefined, settings)) return " ";
  if (leadingLink(repository.top, entry.path)) return "D";
  const standing = await standingLetter(entry, stat, path);
  if (standing !== undefined) return standing;
  if (row === undefined) {
    throw new StatusRefusal(`${entry.path} is an index entry the status matrix did not read`);
  }
  if (row[2] === 0 || stat === undefined) return "D";

  const modeChanged = worktreeModeChanged(
    repository.top,
    entry.path,
    entry.mode,
    settings.fileMode,
  );

  return !contentUnchanged(repository, entry, stat, row, settings) || modeChanged ? "M" : " ";
}

// Whether the file's content reads unchanged: the matrix says so, or the stat git recorded matches (the library
// hashes a file whose stat moved at all; git trusts a matching stat, the content unread, unless the index itself
// is no newer than the file, racy).
function contentUnchanged(
  repository: Repository,
  entry: IndexEntry,
  stat: Stats,
  row: Row,
  settings: StatusSettings,
): boolean {
  if (row[3] === 2 || (row[3] === 1 && row[2] === 1)) return true;

  return statUnchanged(entry, stat, indexMtimeSeconds(repository), settings.trustCtime);
}

// The seconds of the index file's own modification time, which git holds a file's against for the racy case.
function indexMtimeSeconds(repository: Repository): number {
  try {
    return Math.floor(statSync(join(repository.own, INDEX_FILE)).mtimeMs / 1000);
  } catch {
    return 0;
  }
}

// Whether the stat data git recorded matches the file's as match_stat_data compares them on a build without
// nanosecond times (the default): the change time's seconds under core.trustctime, the modification time's seconds,
// the inode, the owner, and the size, each as the index holds it (32 bits); and the entry is not racy, the index
// file being newer than the file's modification time, or its own time unset (is_racy_timestamp), so git read no
// content for it.
function statUnchanged(
  entry: IndexEntry,
  stat: Stats,
  indexSeconds: number,
  trustCtime: boolean,
): boolean {
  const recorded = entry.stat;
  const mtime = Math.floor(stat.mtimeMs / 1000);
  if (recorded.mtimeSeconds !== mtime) return false;
  if (trustCtime && recorded.ctimeSeconds !== Math.floor(stat.ctimeMs / 1000)) return false;
  if (recorded.ino !== stat.ino % WORD) return false;
  if (recorded.uid !== stat.uid || recorded.gid !== stat.gid) return false;
  if (recorded.size !== stat.size % WORD) return false;

  return indexSeconds === 0 || indexSeconds > mtime;
}

// Whether one of the directories above `path` under the tree is a link, which git never follows for a tracked
// path (has_symlink_leading_path): the path then reads as removed.
function leadingLink(top: string, path: string): boolean {
  return directoriesAbove(path).some(
    (directory) => statOf(join(top, directory))?.isSymbolicLink() === true,
  );
}

// What git prints for a submodule's work tree under `--ignore-submodules=dirty`: nothing where its checkout's HEAD
// is the commit the index records or where it is not checked out, deleted where its directory is gone, modified
// where HEAD moved; a directory with content and no repository of its own is refused.
async function gitlinkLetter(repository: Repository, entry: IndexEntry): Promise<string> {
  const directory = join(repository.top, entry.path);
  const stat = statOf(directory);
  if (stat === undefined) return "D";
  if (!stat.isDirectory()) {
    throw new StatusRefusal(`${entry.path} is a submodule's path with no directory at it`);
  }

  const inner = repositoryRootedAt(directory);
  if (inner === undefined) {
    if (readdirSync(directory).length === 0) return " ";

    throw new StatusRefusal(`${entry.path} is a submodule's path holding files and no repository`);
  }

  let head: HeadRef;
  try {
    head = headOid(inner);
  } catch (error) {
    if (!(error instanceof RefError)) throw error;
    head = undefined;
  }
  if (head === undefined) {
    throw new StatusRefusal(`${entry.path} is a submodule whose HEAD the reader cannot resolve`);
  }

  return head === entry.oid ? " " : "M";
}

// The first column of a submodule's path, the index against HEAD: added, deleted, a moved commit as modified; an
// intent-to-add gitlink as absent from the index, as a file's is.
function gitlinkStagedLetter(head: Blob | undefined, entry: IndexEntry | undefined): string {
  if (entry === undefined || entry.intentToAdd) return head === undefined ? " " : "D";
  if (head === undefined) return "A";

  return head.oid === entry.oid ? " " : "M";
}

// The second column of a submodule's path (diff-lib.c, in git's order): nothing under a flag that keeps git from
// the work tree (a sparse checkout clearing it for one that stands), removed where a link stands in its path, an
// intent-to-add gitlink as added where anything stands and removed where nothing does, else as `gitlinkLetter`
// has it.
async function gitlinkWorktreeLetter(
  repository: Repository,
  entry: IndexEntry,
  settings: StatusSettings,
): Promise<string> {
  const stat = statOrUnreached(join(repository.top, entry.path));
  // A path git's lstat fails on other than by absence is reported and passed over (check_removed), a gitlink's
  // as a file's.
  if (stat === UNREACHED) return " ";
  const present = stat !== undefined;
  if (keptFromWorkTree(entry, present, settings)) return " ";
  if (leadingLink(repository.top, entry.path)) return "D";
  if (entry.intentToAdd) return present ? "A" : "D";

  return gitlinkLetter(repository, entry);
}

// The two letters of one tracked path, a file's or a submodule's; a path that is a file on one side and a
// submodule on the other is refused. A submodule under a flag that keeps git from the work tree reads as unchanged
// there, as a file does, a sparse checkout clearing the flag for one that stands the same way.
async function lettersOf(
  repository: Repository,
  path: string,
  head: Blob | undefined,
  entry: IndexEntry | undefined,
  row: Row | undefined,
  settings: StatusSettings,
): Promise<string> {
  const headGitlink = head !== undefined && typeOf(head.mode) === GITLINK_MODE;
  const indexGitlink = entry !== undefined && typeOf(entry.mode) === GITLINK_MODE;
  if (head !== undefined && entry !== undefined && headGitlink !== indexGitlink) {
    throw new StatusRefusal(`${path} changed between a file and a submodule in the index`);
  }
  if (!headGitlink && !indexGitlink) {
    return `${stagedLetter(head, entry)}${await worktreeLetter(repository, entry, row, settings)}`;
  }

  const worktree =
    entry === undefined ? " " : await gitlinkWorktreeLetter(repository, entry, settings);

  return `${gitlinkStagedLetter(head, entry)}${worktree}`;
}

// The changes of every tracked path, files and gitlinks, as the two columns give them; the unchanged left out.
async function changesOf(
  repository: Repository,
  heads: ReadonlyMap<string, Blob>,
  index: ReadonlyMap<string, IndexEntry>,
  rows: ReadonlyMap<string, Row>,
  settings: StatusSettings,
): Promise<Change[]> {
  const changes: Change[] = [];
  for (const path of new Set([...heads.keys(), ...index.keys()])) {
    const code = await lettersOf(
      repository,
      path,
      heads.get(path),
      index.get(path),
      rows.get(path),
      settings,
    );
    if (code !== "  ") changes.push({ kind: "path", code, path });
  }

  return changes;
}

// The mode git gives a work tree entry in a diff (create_ce_mode): a link, a directory (a gitlink), or a regular
// file by its owner's executable bit under core.fileMode.
function diffMode(stat: Stats, fileMode: boolean): number {
  if (stat.isSymbolicLink()) return SYMLINK_MODE;
  if (stat.isDirectory()) return GITLINK_MODE;

  return fileMode && executable(stat.mode) ? EXECUTABLE_FILE_MODE : PLAIN_FILE_MODE;
}

// The blob a work tree entry is to the diff (diff-files): a link's target or a file's content hashed, under the
// mode git gives it.
async function worktreeBlob(
  top: string,
  path: string,
  fileMode: boolean,
): Promise<Blob | undefined> {
  const stat = statOf(join(top, path));
  // A directory, a pipe, or a socket is no blob (and a pipe would block a read).
  if (stat === undefined || !(stat.isFile() || stat.isSymbolicLink())) return undefined;

  let object: Buffer;
  try {
    object = stat.isSymbolicLink()
      ? Buffer.from(readlinkSync(join(top, path)))
      : readFileSync(join(top, path));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EACCES") {
      throw new StatusRefusal(
        `${path} is an intent-to-add file the reader may not read, whose blob git's rename pass fills`,
      );
    }
    throw error;
  }

  return { mode: diffMode(stat, fileMode), oid: (await git.hashBlob({ object })).oid };
}

// The sides of each column's diff, as diffcore-rename sees them: the staged column pairs HEAD's deleted blobs with
// the index's added ones, the work tree column the index's deleted with the work tree's intent-to-add files.
async function renameSides(
  top: string,
  changes: readonly Change[],
  heads: ReadonlyMap<string, Blob>,
  index: ReadonlyMap<string, IndexEntry>,
  fileMode: boolean,
): Promise<RenameSides[]> {
  const staged: RenameSides = {
    column: 0,
    checkedOut: new Set(),
    deleted: new Map(
      changes.flatMap((change) => {
        const head = heads.get(change.path);

        return change.code[0] === "D" && head !== undefined ? [[change.path, head]] : [];
      }),
    ),
    added: new Map(
      changes.flatMap((change) => {
        const entry = index.get(change.path);

        return change.code[0] === "A" && entry !== undefined ? [[change.path, entry]] : [];
      }),
    ),
  };
  const worktreeAdded = new Map<string, Blob>();
  const checkedOut = new Set<string>();
  for (const change of changes) {
    if (change.code[1] !== "A") continue;
    const blob = await worktreeBlob(top, change.path, fileMode);
    if (blob !== undefined) worktreeAdded.set(change.path, blob);
    else if (statOf(join(top, change.path))?.isDirectory() === true) checkedOut.add(change.path);
  }
  const worktree: RenameSides = {
    column: 1,
    checkedOut,
    deleted: new Map(
      changes.flatMap((change) => {
        const entry = index.get(change.path);

        return change.code[1] === "D" && entry !== undefined ? [[change.path, entry]] : [];
      }),
    ),
    added: worktreeAdded,
  };

  return [staged, worktree];
}

// Whether two blobs are one to the exact pass (find_identical_files): the same object, and the same mode unless
// both are regular files.
function identical(source: Blob, target: Blob): boolean {
  if (source.oid !== target.oid) return false;
  if (typeOf(source.mode) === REGULAR_FILE && typeOf(target.mode) === REGULAR_FILE) return true;

  return source.mode === target.mode;
}

// Whether two paths share their last component (basename_same), which the exact pass prefers among equals.
function sameBasename(left: string, right: string): boolean {
  return left.slice(left.lastIndexOf("/") + 1) === right.slice(right.lastIndexOf("/") + 1);
}

// The exact pairs of one column as diffcore-rename's exact pass makes them: each added path in byte order takes
// the deleted path of its blob not taken yet, the one of its basename among several; several of other basenames
// git takes by its own hash order, which is refused.
function exactPairs(sides: RenameSides): Map<string, string> {
  const used = new Set<string>();
  const pairs = new Map<string, string>();
  for (const [target, blob] of [...sides.added].sort(([left], [right]) => byBytes(left, right))) {
    const candidates = [...sides.deleted].filter(
      ([source, candidate]) => !used.has(source) && identical(candidate, blob),
    );
    if (candidates.length === 0) continue;
    if (candidates.length > IDENTICAL_CANDIDATES_WEIGHED) {
      throw new StatusRefusal(
        `${target} is added with the content of more deleted paths than git's exact pass weighs`,
      );
    }
    const chosen =
      candidates.length === 1
        ? candidates
        : candidates.filter(([source]) => sameBasename(source, target));
    if (chosen.length !== 1) {
      throw new StatusRefusal(
        `${target} is added with the content of several deleted paths, which git pairs by its own order`,
      );
    }
    const [source] = chosen[0] as [string, Blob];
    pairs.set(target, source);
    used.add(source);
  }

  return pairs;
}

// The renames git pairs in one column with no similarity to compute (diffcore-rename's exact pass): a deletion and
// an addition of one blob become one `R` entry under the new path, the source's letter in that column cleared. A
// regular file deleted beside one added otherwise, git pairs by content similarity this reader does not compute:
// refused; a link or a submodule it pairs by identity alone. Under copy detection a deletion or change beside an
// addition, or a deleted blob added twice, git may pair as a copy: refused.
function pairedColumn(
  changes: readonly Change[],
  sides: RenameSides,
  renames: StatusSettings["renames"],
): Change[] {
  const { column, deleted, added, checkedOut } = sides;
  // An intent-to-add path at which a checked-out repository stands reads as a change, not an addition, once git's
  // rename pass runs: over any deletion, and under copy detection over any change too, a source either way
  // (wt-status fills the gitlink's object and compares it to the entry's).
  const passRuns =
    deleted.size > 0 ||
    (renames === "copies" && changes.some((change) => change.code[column] === "M"));
  const repointed: Change[] = passRuns
    ? changes.map((change) =>
        checkedOut.has(change.path) ? { ...change, code: `${change.code[0]}M` } : change,
      )
    : [...changes];
  if (added.size === 0) return repointed;
  if (renames === "copies") {
    const twice = [...deleted].some(
      ([, blob]) =>
        [...added.values()].filter((candidate) => identical(blob, candidate)).length > 1,
    );
    if (twice || changes.some((change) => change.code[column] === "M")) {
      throw new StatusRefusal(
        "an addition stands beside a change or a twice-added blob under copy detection, which git may pair as a copy",
      );
    }
  }
  if (deleted.size === 0) return repointed;

  const pairs = exactPairs(sides);
  const paired = new Set(pairs.values());
  const regular = (blob: Blob): boolean => typeOf(blob.mode) === REGULAR_FILE;
  const looseSource = [...deleted].some(([path, blob]) => !paired.has(path) && regular(blob));
  const looseTarget = [...added].some(([path, blob]) => !pairs.has(path) && regular(blob));
  if (looseSource && looseTarget) {
    throw new StatusRefusal(
      "an addition stands beside a deletion of other content, which git may pair as a rename",
    );
  }

  const other = column === 0 ? 1 : 0;
  return repointed.flatMap((change): Change[] => {
    const from = pairs.get(change.path);
    if (from !== undefined) {
      const code = column === 0 ? `R${change.code[1]}` : `${change.code[0]}R`;

      return [{ kind: "rename", code, path: change.path, from }];
    }
    if (!paired.has(change.path)) return [change];

    const rest = change.code[other] as string;
    if (rest === " ") return [];

    return [{ ...change, code: column === 0 ? ` ${rest}` : `${rest} ` }];
  });
}

// The attributes file a setting names, at its default place with none, none at all under an empty setting or
// where nothing stands at the named path; a directory there reads as none.
function attributesFileOf(
  named: string | undefined,
  repository: Repository,
  userHome: string,
): [path: string, noFollow: boolean, indexed: Buffer | undefined, directoryAs: "none"][] {
  if (named === "") return [];
  const path =
    named === undefined
      ? join(userHome, DEFAULT_ATTRIBUTES_FILE)
      : namedPath(named, repository, userHome);

  return path === undefined ? [] : [[path, false, undefined, "none"]];
}

// The attributes of every attributes file git reads for the tracked paths: the repository's info/attributes, the
// user's, and the tree's own `.gitattributes` at the top and in each directory above a tracked path (read without
// following a link, the index's where the work tree lacks it), whether the tree's rules exclude the file or not.
function attributesOf(
  repository: Repository,
  userHome: string,
  configuration: GitConfiguration,
  paths: Iterable<string>,
  indexed: IndexedRules,
): string[] {
  // An empty core.attributesFile names no file, the default included, as git reads it; one with no value at all
  // fails every command (`missing value`).
  const named = valuedPath(configuration.entries, "core.attributesFile");
  const directories = new Set<string>([""]);
  for (const path of paths)
    for (const directory of directoriesAbove(path)) directories.add(directory);
  const files: [path: string, noFollow: boolean, indexed?: Buffer, directoryAs?: "none"][] = [
    [join(repository.common, INFO_ATTRIBUTES), false, undefined, "none"],
    ...attributesFileOf(named, repository, userHome),
    ...[...directories].map((directory): [string, boolean, Buffer | undefined] => {
      const relative = directory === "" ? ATTRIBUTES_FILE : `${directory}/${ATTRIBUTES_FILE}`;

      return [join(repository.top, relative), true, indexed.get(relative)];
    }),
  ];

  // A comment is a line whose first non-blank character is `#` (attr.c); a `#` inside a pattern is the pattern's.
  return files
    .flatMap(
      ([file, noFollow, fallback, directoryAs]) =>
        withoutBom(ruleBytes(file, noFollow, fallback, directoryAs))
          ?.toString("utf8")
          .split(/\r?\n/) ?? [],
    )
    .map((line) => line.split("\0")[0]?.trim() ?? "")
    .filter((line) => line !== "" && !line.startsWith(COMMENT))
    .flatMap((line) => line.split(/\s+/).slice(1));
}

// The bytes of an attributes file without the UTF-8 byte order mark git skips (attr.c).
function withoutBom(bytes: Buffer | undefined): Buffer | undefined {
  if (bytes === undefined) return undefined;

  return bytes.subarray(0, BYTE_ORDER_MARK.length).equals(BYTE_ORDER_MARK)
    ? bytes.subarray(BYTE_ORDER_MARK.length)
    : bytes;
}

// A filter attribute naming no driver of the repository's own configuration (one it names the harness switches
// off, comparing raw bytes as this reader does), or a work tree encoding: each makes git compare other bytes than
// the tree holds, so either is refused.
function refuseFilters(attributes: readonly string[], drivers: ReadonlySet<string>): void {
  for (const attribute of attributes) {
    const filter = FILTER_ATTRIBUTE.exec(attribute)?.[1];
    if (filter !== undefined && !drivers.has(filter)) {
      throw new StatusRefusal(
        `a filter attribute names ${filter}, a driver the repository's own configuration does not name, so git may compare other bytes than the tree holds`,
      );
    }
    if (attribute.startsWith(ENCODING_ATTRIBUTE)) {
      throw new StatusRefusal("a working-tree-encoding attribute re-encodes what git compares");
    }
  }
}

// Whether the attributes normalize text on the way into the index.
function normalizes(attributes: readonly string[]): boolean {
  return attributes.some(
    (attribute) =>
      NORMALIZING_ATTRIBUTES.has(attribute) ||
      NORMALIZING_PREFIXES.some((prefix) => attribute.startsWith(prefix)),
  );
}

// A tracked regular file whose bytes git reads under an end-of-line or ident rule (one the matrix found changed,
// or whose stat git does not trust, so it compares the converted bytes to the stored ones) carrying what the rule
// normalizes (a carriage return, the ident keyword) is refused: git may read it changed where the bytes match, or
// unchanged where they differ.
function refuseNormalizedChanges(
  repository: Repository,
  tracked: TrackedState,
  ident: boolean,
): void {
  const { index, changes, settings } = tracked;
  const indexSeconds = indexMtimeSeconds(repository);
  const changed = new Set(
    changes.filter((change) => change.code[1] === "M").map((change) => change.path),
  );
  // Whether git reads the file's bytes: a change the matrix found, or a stat it does not trust.
  const read = (entry: IndexEntry, stat: Stats): boolean =>
    changed.has(entry.path) ||
    (!keptFromWorkTree(entry, true, settings) &&
      !statUnchanged(entry, stat, indexSeconds, settings.trustCtime));
  for (const entry of index.values()) {
    if (typeOf(entry.mode) !== REGULAR_FILE) continue;
    const path = join(repository.top, entry.path);
    const stat = statOrUnreached(path);
    if (stat === UNREACHED || stat === undefined || !stat.isFile() || !read(entry, stat)) continue;
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      continue;
    }
    if (bytes.includes(CARRIAGE_RETURN) || (ident && bytes.includes(IDENT_KEYWORD))) {
      throw new StatusRefusal(
        `${entry.path} carries what an end-of-line or ident rule normalizes on the way into the index, so git may read it otherwise than its bytes`,
      );
    }
  }
}

// The attributes that would make git compare other bytes than the tree holds, refused where they would speak.
function refuseNormalization(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
  indexed: IndexedRules,
  tracked: TrackedState,
): void {
  const attributes = attributesOf(
    repository,
    userHome,
    configuration,
    tracked.index.keys(),
    indexed,
  );
  refuseFilters(attributes, new Set(localFilters(configuration)));
  if (normalizes(attributes)) {
    refuseNormalizedChanges(repository, tracked, attributes.includes("ident"));
  }
}

// The header `status.branch` adds above the entries: the branch at the end of HEAD's symbolic chain (its name under
// `refs/heads/`, the ref itself elsewhere), HEAD detached, or no commits yet on the branch; a branch with an
// upstream configured is refused, since the header then counts commits ahead and behind.
function branchHeader(
  repository: Repository,
  head: HeadRef,
  entries: readonly ConfigEntry[],
): string {
  const target = headTarget(repository);
  if (target.oid !== undefined) return DETACHED_HEADER;

  const branch = target.ref.startsWith(HEADS_PREFIX)
    ? target.ref.slice(HEADS_PREFIX.length)
    : target.ref;
  // An upstream stands where both the remote and the merge ref are configured; one alone names none.
  if (
    lastValue(entries, `branch.${branch}.merge`) !== undefined &&
    lastValue(entries, `branch.${branch}.remote`) !== undefined
  ) {
    throw new StatusRefusal(
      `status.branch is on and ${branch} has an upstream, whose ahead and behind counts the reader does not compute`,
    );
  }

  return head === undefined ? `${NO_COMMITS_HEADER}${branch}` : `${BRANCH_HEADER}${branch}`;
}

// The index's state the untracked walk reads against, each key folded under core.ignoreCase as git's name hash
// folds it.
function trackedOf(index: ReadonlyMap<string, IndexEntry>, ignoreCase: boolean): Tracked {
  const key = ignoreCase ? asciiFolded : (path: string): string => path;
  const gitlinks = new Set<string>();
  const paths = new Set<string>();
  for (const entry of index.values()) {
    (typeOf(entry.mode) === GITLINK_MODE ? gitlinks : paths).add(key(entry.path));
  }

  return {
    paths,
    spelledPaths: new Set(index.keys()),
    gitlinks,
    directories: new Set([...index.keys()].flatMap(directoriesAbove).map(key)),
    key,
  };
}

// The lines, as `shortStatus` says; a refusal is thrown as a StatusRefusal, an unavailable status as a
// StatusUnavailable.
async function statusLines(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
  workspace: string,
): Promise<string[]> {
  if (objectFormat(repository) !== "sha1") {
    throw new StatusRefusal(
      "the repository's object format is not sha1, which the reader does not read",
    );
  }

  if (hasAlternates(repository)) {
    throw new StatusRefusal(
      "the repository names an alternate object store, whose objects the library does not read",
    );
  }
  refuseUnreadPackIndexes(repository);

  const settings = settingsOf(configuration);
  refuseWorkspaceBelowTop(repository, configuration, workspace);
  const entries = await indexEntriesOf(repository);
  const undecodable = entries.find((entry) => entry.path.includes(REPLACEMENT_CHARACTER));
  if (undecodable !== undefined) {
    throw new StatusRefusal(
      `${undecodable.path} is a name outside UTF-8, whose bytes git prints and this reader cannot carry`,
    );
  }
  const unmerged = entries.find((entry) => entry.stage !== 0);
  if (unmerged !== undefined) {
    throw new StatusRefusal(
      `${unmerged.path} is unmerged, which the status matrix reads as a content change`,
    );
  }
  const backslashed = entries.find((entry) => entry.path.includes("\\"));
  if (backslashed !== undefined) {
    throw new StatusRefusal(
      `${backslashed.path} carries a backslash, which the library reads as a separator`,
    );
  }

  const fs = repositoryFs(repository);
  const index = new Map(entries.map((entry) => [entry.path, entry]));
  const indexed = await indexedRules(fs, repository, entries);
  // HEAD's object is read here, not by the library, whose lookup of a name tries other namespaces too.
  const head = headOid(repository);
  const heads = await headEntries(fs, repository, head);
  const undecodableHead = [...heads.keys()].find((path) => path.includes(REPLACEMENT_CHARACTER));
  if (undecodableHead !== undefined) {
    throw new StatusRefusal(
      `${undecodableHead} is a name outside UTF-8, whose bytes git prints and this reader cannot carry`,
    );
  }
  const rows = await matrixOf(fs, repository, head, [...index.keys(), ...heads.keys()]);
  let changes = await changesOf(repository, heads, index, rows, settings);
  if (settings.renames !== "off") {
    const sides = await renameSides(repository.top, changes, heads, index, settings.fileMode);
    for (const side of sides) {
      changes = pairedColumn(changes, side, settings.renames);
    }
  }
  refuseNormalization(repository, configuration, userHome, indexed, { index, changes, settings });

  const rules = excludeRules(repository, configuration, userHome, settings.ignoreCase, indexed);
  const untracked =
    settings.untracked === "no"
      ? []
      : untrackedEntries(
          repository,
          trackedOf(index, settings.ignoreCase),
          rules,
          settings.untracked === "all",
          settings.ignoreCase,
        );

  return [
    ...(settings.branchHeader ? [branchHeader(repository, head, configuration.entries)] : []),
    ...changes
      .sort((left, right) => byBytes(left.path, right.path))
      .map((change) => `${change.code} ${renderedPath(change, settings.quotePath)}`),
    ...untracked.map((entry) => `${UNTRACKED} ${quoted(entry, settings.quotePath)}`),
  ];
}

// git prints a path relative to its working directory under status.relativePaths (the default), so a workspace
// below the work tree's top (core.worktree putting the top above it) prints other paths than this reader's, from
// the top: refused by name there. Read after the settings, whose validation (git_status_config) comes first in
// git and leaves the status unavailable on a value it refuses.
function refuseWorkspaceBelowTop(
  repository: Repository,
  configuration: GitConfiguration,
  workspace: string,
): void {
  if (!booleanOf(configuration.entries, "status.relativePaths", true)) return;
  let real: string;
  try {
    real = realpathSync.native(workspace);
  } catch {
    return;
  }
  if (real !== repository.top) {
    throw new StatusRefusal(
      `${workspace} stands below the work tree's top ${repository.top}, where git prints its paths relative to the workspace`,
    );
  }
}

/**
 * The short status of `repository` as git would print it under `configuration` for a user at `userHome`, read
 * from `workspace` (the top itself where unsaid): the lines, none for a clean tree; unavailable where git refuses
 * the status; or the state the reader cannot render. The index is read and never written.
 */
export async function shortStatus(
  repository: Repository,
  configuration: GitConfiguration,
  userHome: string,
  workspace: string = repository.top,
): Promise<StatusOutcome> {
  try {
    return {
      kind: "lines",
      lines: await statusLines(repository, configuration, userHome, workspace),
    };
  } catch (error) {
    if (error instanceof StatusUnavailable) return { kind: "unavailable" };
    if (
      error instanceof StatusRefusal ||
      error instanceof ExcludeRefusal ||
      error instanceof ConfigError ||
      error instanceof IndexError ||
      error instanceof RefError
    ) {
      return { kind: "refused", state: error.message };
    }

    throw error;
  }
}
