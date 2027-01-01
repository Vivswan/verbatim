// Git's configuration as the files spell it (config.c): the system file, the user-level files, the repository's
// own, and its worktree's, read in git's precedence with no git binary, so a derive names the user and reads the
// settings that shape a status and a log as the harness's git on the same machine would. An include is followed
// where its condition is one git judges from the files (a directory, a worktree, a branch, each matched literally
// with the pattern as git prepares it); a condition carrying a glob character, or one the reader cannot judge,
// refuses by name, since a silent miss would read another identity than git does. The grammar is read here: isomorphic-git exports a configuration reader, but it reads one
// file, asynchronously, with no include and no scope, and the `ini` package quotes a subsection in its own form and
// reads no continuation line, both of which git's grammar has.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import stripBom from "strip-bom";
import { asciiFolded, errorCode, isMissing, isUnderFile, within } from "../shared/fs.ts";
import type { Repository } from "./repository.ts";

// git's system file where its build puts it on a host laid out by the filesystem hierarchy standard, what the
// fence shows the harness; a git built under another prefix keeps its own beside it, unread here.
const SYSTEM_FILES = ["/etc/gitconfig"] as const;
const USER_FILES = [join(".config", "git", "config"), ".gitconfig"] as const;
const LOCAL_FILE = "config";
const WORKTREE_FILE = "config.worktree";
const INCLUDE_SECTION = "include";
const INCLUDE_IF_SECTION = "includeif";
const PATH_NAME = "path";
const FILTER_SECTION = "filter";
const CORE_SECTION = "core";
const USER_FILE_NAMES = new Set(["excludesfile", "attributesfile"]);
// git follows includes this deep before it refuses the file (MAX_INCLUDE_DEPTH).
const INCLUDE_DEPTH = 10;
const HOME_PREFIX = "~/";
// git expands this lead to its installation prefix (interpolate_path), which no file tells this reader.
const INSTALL_PREFIX = "%(prefix)/";
const RELATIVE_PREFIX = "./";
// The conditions this reader judges, by what each matches its pattern against (include_condition_is_true): the
// repository's own directory, its work tree, HEAD's branch; and the two it refuses, a remote's url match (the
// remotes unread here) and a hostname match (judged by a git newer than 2.56, so what the harness's git says is
// unmeasured).
const GIT_DIRECTORY_CONDITIONS = new Set(["gitdir", "gitdir/i"]);
const WORK_TREE_CONDITIONS = new Set(["worktree", "worktree/i"]);
const BRANCH_CONDITION = "onbranch";
const CASELESS_SUFFIX = "/i";
const REFUSED_CONDITIONS = new Set(["hasconfig", "hostname"]);
// The characters git's matcher reads as more than themselves (is_glob_special); a condition holding one after
// the lead git compares literally is refused, since this reader matches the rest literally too.
const GLOB_CHARACTER = /[*?[\\]/;
const SECTION_NAME = /^[A-Za-z0-9.-]+$/;
const VARIABLE_NAME = /^[A-Za-z][A-Za-z0-9-]*$/;
const COMMENT_START = new Set(["#", ";"]);
const ESCAPES: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  b: "\b",
  '"': '"',
  "\\": "\\",
};
const TRUE_WORDS = new Set(["true", "yes", "on"]);
const FALSE_WORDS = new Set(["false", "no", "off", ""]);
// git's integer grammar for a configuration value (git_parse_signed): leading whitespace as strtoimax skips it,
// a sign, then hex after 0x, octal after 0, or decimal, and a unit letter scaling by a power of 1024.
const INTEGER = /^[ \t\n\v\f\r]*([+-]?)(0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)([kmg]?)$/i;
// A `0b` spelling strtoimax reads on some C libraries (glibc 2.38) and not others: what the harness's git reads
// is the platform's, so a reading of one refuses by name.
const BINARY_INTEGER = /^[ \t\n\v\f\r]*[+-]?0b[01]+[kmg]?$/i;
/** The largest value git reads into an int (git_parse_int), which a boolean's integer form and most settings take. */
export const LARGEST_INT = 2 ** 31 - 1;
const UNITS: Readonly<Record<string, number>> = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 };

/** One setting as its file spells it: the section and variable names in lower case, the subsection as written, the value, and whether the name stood bare (which git prints as empty and reads as true). */
export interface ConfigEntry {
  readonly section: string;
  readonly subsection: string | undefined;
  readonly name: string;
  readonly value: string;
  readonly bare: boolean;
}

/** The configuration a reading of a repository stands under. */
export interface GitConfiguration {
  /** Every scope's entries in git's precedence, the later overriding: the system file, the user-level files, the repository's own, its worktree's. */
  readonly entries: readonly ConfigEntry[];

  /** The repository's own file's entries as written, an include's unfollowed: what the harness's own reading of that file sees. */
  readonly local: readonly ConfigEntry[];
}

/** What a conditional include is judged against: the repository's own directory in its real and its spelled form, its work tree's top, and HEAD's branch, none outside one. */
export interface IncludeContext {
  readonly gitDirectory?: readonly string[];
  readonly workTree?: readonly string[];
  readonly branch?: string;
}

/**
 * A directory condition's pattern as git prepares it (prepare_include_condition_pattern), matched literally: the
 * lead git compares literally (a `./` pattern's real directory with its slash, else none), the rest, whether a
 * rootless pattern stands at any depth (git's double star before a slash), and whether a trailing slash takes
 * everything beneath (git's slash and double star).
 */
interface ConditionPattern {
  readonly lead: string;
  readonly rest: string;
  readonly anyDepth: boolean;
  readonly under: boolean;
}

/** A reading git's own configuration grammar refuses, or one this reader cannot follow as git would. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** A value and how many lines it took, continuation lines included. */
interface ParsedValue {
  readonly value: string;
  readonly consumed: number;
}

/** One variable as the parser reads it: its name, its value, whether it stood bare, and the lines it took. */
interface Variable extends ParsedValue {
  readonly name: string;
  readonly bare: boolean;
}

/** A section header as the parser reads it: its names, and the rest of the line after `]`. */
interface Header {
  readonly section: string;
  readonly subsection: string | undefined;
  readonly rest: string;
}

/** The parser's state inside one value: the text left on the line, the line's index, the value so far, the whitespace run held back, and whether a quote is open. */
interface ValueState {
  line: string;
  at: number;
  value: string;
  spaces: string;
  quoted: boolean;
}

/** Whether `entry` is the setting `key` names: section and name letter case aside, the subsection as spelled; a key with no section names nothing, as git's own lookup refuses one. */
export function isKey(entry: ConfigEntry, key: string): boolean {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  if (first === -1) return false;

  const section = key.slice(0, first).toLowerCase();
  const name = key.slice(last + 1).toLowerCase();
  const subsection = first === last ? undefined : key.slice(first + 1, last);

  return entry.section === section && entry.name === name && entry.subsection === subsection;
}

/** The value the last entry under `key` gives, as `git config <key>` prints it (a bare name empty); none where no entry does. */
export function lastValue(entries: readonly ConfigEntry[], key: string): string | undefined {
  return entries.findLast((entry) => isKey(entry, key))?.value;
}

// The radix git reads digits in: hex after 0x, octal after a leading zero, decimal otherwise.
function radixOf(digits: string): number {
  if (digits.toLowerCase().startsWith("0x")) return 16;

  return digits.startsWith("0") ? 8 : 10;
}

/** The integer a value spells under git's grammar (a sign, hex, octal, decimal, a unit letter); none where it spells no integer, or one outside `-largest - 1` to `largest`, which git reads as out of range. */
export function integerOf(value: string, largest = Number.MAX_SAFE_INTEGER): number | undefined {
  const match = INTEGER.exec(value);
  if (match === null) return undefined;

  const [, sign = "", digits = "", unit = ""] = match;
  const radix = radixOf(digits);
  const magnitude = Number.parseInt(radix === 16 ? digits.slice(2) : digits, radix);
  const integer = (sign === "-" ? -1 : 1) * magnitude * (UNITS[unit.toLowerCase()] as number);

  return integer > largest || integer < -largest - 1 ? undefined : integer;
}

/** The boolean an entry spells as git_parse_maybe_bool reads it: a bare name true, a true or false word, a non-zero integer true; none where it spells no boolean. */
export function maybeBoolean(entry: ConfigEntry): boolean | undefined {
  if (entry.bare) return true;

  const word = entry.value.toLowerCase();
  if (TRUE_WORDS.has(word)) return true;
  if (FALSE_WORDS.has(word)) return false;

  const integer = integerOf(entry.value, LARGEST_INT);

  return integer === undefined ? undefined : integer !== 0;
}

/** Whether a value spells an integer with the binary prefix, which the platform's C library may or may not read. */
export function binarySpelled(value: string): boolean {
  return BINARY_INTEGER.test(value);
}

/**
 * Whether the last entry under `key` is a boolean git reads as true (git_parse_maybe_bool); `fallback` where none
 * stands. Every entry under the key is read on the way, as git reads each on its way to the last.
 *
 * @throws {ConfigError} an entry's value is one git reads as no boolean, or one spelled in binary, which the
 *   platform decides
 */
export function booleanOf(
  entries: readonly ConfigEntry[],
  key: string,
  fallback: boolean,
): boolean {
  let value = fallback;
  for (const entry of entries) {
    if (!isKey(entry, key)) continue;
    if (binarySpelled(entry.value)) {
      throw new ConfigError(
        `${key} is ${JSON.stringify(entry.value)}, a binary spelling the platform's C library decides`,
      );
    }
    const read = maybeBoolean(entry);
    if (read === undefined) {
      throw new ConfigError(
        `${key} is ${JSON.stringify(entry.value)}, which git reads as no boolean`,
      );
    }
    value = read;
  }

  return value;
}

/** The filters the repository's own configuration file names (`filter.<name>.<setting>`), an include's unread: what the harness's own override reads. */
export function localFilters(configuration: GitConfiguration): string[] {
  const names = configuration.local.flatMap((entry) =>
    entry.section === FILTER_SECTION && entry.subsection !== undefined ? [entry.subsection] : [],
  );

  return [...new Set(names)];
}

// A quoted subsection's text from `line` at `from` (after the opening quote): a backslash yields the character
// after it, the closing quote ends it; the text and the index after that quote.
function quotedSubsection(line: string, from: number, where: string): [text: string, end: number] {
  let text = "";
  for (let at = from; at < line.length; at += 1) {
    const char = line[at] as string;
    if (char === '"') return [text, at + 1];
    if (char !== "\\") {
      text += char;
      continue;
    }
    at += 1;
    if (at >= line.length) throw new ConfigError(`bad config line ${where}`);
    text += line[at];
  }

  throw new ConfigError(`bad config line ${where}`);
}

// A section header: the section in lower case, the subsection as quoted or in lower case with the rest of a dotted
// name, and whatever follows the closing bracket, which git reads on as a variable line.
function headerOf(line: string, where: string): Header {
  const quote = line.indexOf('"');
  const close = line.indexOf("]");
  if (close === -1) throw new ConfigError(`bad config line ${where}`);

  if (quote === -1 || quote > close) {
    // The plain form takes no whitespace between the brackets (get_base_var hands any to the quoted form).
    const name = line.slice(1, close);
    if (!SECTION_NAME.test(name)) throw new ConfigError(`bad config line ${where}`);
    const dot = name.indexOf(".");
    const section = dot === -1 ? name.toLowerCase() : name.slice(0, dot).toLowerCase();
    const subsection = dot === -1 ? undefined : name.slice(dot + 1).toLowerCase();

    return { section, subsection, rest: line.slice(close + 1) };
  }

  // The quoted form takes whitespace before the quote, some and nothing else, none after the bracket.
  const name = line.slice(1, quote).replace(/[ \t]+$/, "");
  if (name.length === quote - 1 || !SECTION_NAME.test(name)) {
    throw new ConfigError(`bad config line ${where}`);
  }
  const [subsection, after] = quotedSubsection(line, quote + 1, where);
  if (line[after] !== "]") throw new ConfigError(`bad config line ${where}`);

  return { section: name.toLowerCase(), subsection, rest: line.slice(after + 1) };
}

// A backslash at the state's head (parse_value): before a line end it continues the value on the next line, before
// an escape letter it yields that character; anything else is a bad line.
function escaped(state: ValueState, lines: readonly string[], where: string): void {
  if (state.line === "") {
    state.at += 1;
    if (state.at >= lines.length) throw new ConfigError(`bad config line ${where}`);
    state.line = lines[state.at] as string;
    return;
  }

  const character = ESCAPES[state.line[0] as string];
  if (character === undefined) throw new ConfigError(`bad config line ${where}`);
  state.line = state.line.slice(1);
  state.value += state.spaces + character;
  state.spaces = "";
}

// One character of a value: a quote toggles the span, a comment character outside quotes ends the value, a
// whitespace run outside quotes is dropped while the value is still empty (a continuation's leading whitespace
// included) and held back until text follows it otherwise, so trailing whitespace goes.
function consumed(state: ValueState, char: string): boolean {
  if (char === '"') {
    // The whitespace held back goes in before the quote, as parse_value flushes it for any byte but a space.
    state.value += state.spaces;
    state.spaces = "";
    state.quoted = !state.quoted;
    return true;
  }
  if (!state.quoted && COMMENT_START.has(char)) return false;
  if (!state.quoted && (char === " " || char === "\t")) {
    if (state.value !== "") state.spaces += char;
    return true;
  }

  state.value += state.spaces + char;
  state.spaces = "";
  return true;
}

// A value as parse_value reads it: `text` is the line's remainder after the `=`, `lines` and `index` the file for a
// backslash before a line end, which continues the value on the next line; leading whitespace goes.
function parsedValueOf(
  text: string,
  lines: readonly string[],
  index: number,
  where: string,
): ParsedValue {
  const state: ValueState = {
    line: text.replace(/^[ \t]+/, ""),
    at: index,
    value: "",
    spaces: "",
    quoted: false,
  };

  for (;;) {
    const char = state.line[0];
    if (char === undefined) {
      if (state.quoted) throw new ConfigError(`bad config line ${where}`);
      break;
    }
    state.line = state.line.slice(1);
    if (char === "\\") {
      escaped(state, lines, where);
      continue;
    }
    if (!consumed(state, char)) break;
  }

  // git keeps the value as a C string, so a NUL ends it.
  return { value: state.value.split("\0")[0] as string, consumed: state.at - index + 1 };
}

// A variable line: the name in lower case, then a value after `=`, or bare before a line end.
function variableOf(
  line: string,
  lines: readonly string[],
  index: number,
  where: string,
): Variable {
  const nameEnd = line.search(/[=\s#;]/);
  const name = (nameEnd === -1 ? line : line.slice(0, nameEnd)).toLowerCase();
  if (!VARIABLE_NAME.test(name)) throw new ConfigError(`bad config line ${where}`);

  // A bare name ends its line (get_value): a comment after it is a bad line to git.
  const rest = nameEnd === -1 ? "" : line.slice(nameEnd).replace(/^[ \t]+/, "");
  if (rest === "") return { name, value: "", bare: true, consumed: 1 };
  if (!rest.startsWith("=")) throw new ConfigError(`bad config line ${where}`);

  return { name, bare: false, ...parsedValueOf(rest.slice(1), lines, index, where) };
}

// Every entry of a configuration file's text, section headers setting where the variables after them belong, a
// variable on a header's own line read as git reads it, and one before any section listed under none.
function entriesOf(text: string, file: string): ConfigEntry[] {
  // git skips a byte order mark opening the file before reading it.
  const lines = stripBom(text).split(/\r?\n/);
  const entries: ConfigEntry[] = [];
  let section = "";
  let subsection: string | undefined;
  let index = 0;

  while (index < lines.length) {
    const where = `${index + 1} in file ${file}`;
    let line = (lines[index] as string).replace(/^[ \t]+/, "");
    if (line.startsWith("[")) {
      const header = headerOf(line, where);
      section = header.section;
      subsection = header.subsection;
      line = header.rest.replace(/^[ \t]+/, "");
    }
    if (line.trim() === "" || COMMENT_START.has(line[0] as string)) {
      index += 1;
      continue;
    }

    const variable = variableOf(line, lines, index, where);
    entries.push({
      section,
      subsection,
      name: variable.name,
      value: variable.value,
      bare: variable.bare,
    });
    index += variable.consumed;
  }

  return entries;
}

/**
 * The entries of the configuration file at `path` as written, none where it is absent (or, with
 * `unreadableAsAbsent`, may not be read, as git takes its two user-level files).
 *
 * @throws {ConfigError} the file cannot be read for another reason than absence, or git's grammar refuses it
 */
export function fileEntries(path: string, unreadableAsAbsent = false): ConfigEntry[] | undefined {
  let text: string;
  try {
    // A path that is no regular file (a pipe, which a read would block on) is refused before any read.
    if (!statSync(path).isFile()) {
      throw new ConfigError(`${path} is no regular file, which git reads no configuration from`);
    }
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    if (isMissing(error)) return undefined;
    // git reads its two user-level files past a permission refusal (ACCESS_EACCES_OK), as absent.
    if (unreadableAsAbsent && errorCode(error) === "EACCES") return undefined;

    throw new ConfigError(
      `${path} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return entriesOf(text, path);
}

/**
 * A path as git spells one named in a configuration: `~/` to the user home, a relative one under `base`, the
 * spelling kept whole (no `..` collapsed, no link resolved), so the kernel places it on open as it places it for
 * git (a `..` after a link goes through the link) and a nested include's own relative paths hang off the spelling,
 * not the target; nothing where nothing stands at it, which git reads as absent.
 *
 * @throws {ConfigError} the path names another user's home, which this reader does not expand, or git's
 *   installation prefix, which no file tells it
 */
export function expandedPath(path: string, base: string, userHome: string): string | undefined {
  if (path.startsWith(INSTALL_PREFIX)) {
    throw new ConfigError(
      `${path} names git's installation prefix, which this reader cannot know without the binary`,
    );
  }
  let spelled = path;
  if (spelled.startsWith(HOME_PREFIX)) spelled = `${userHome}/${spelled.slice(HOME_PREFIX.length)}`;
  else if (spelled.startsWith("~")) {
    throw new ConfigError(`${path} names another user's home, which this reader does not expand`);
  } else if (!spelled.startsWith("/")) spelled = `${base}/${spelled}`;

  return standsForGit(spelled) ? spelled : undefined;
}

// Whether a named path stands to git's access check: nothing stands where the path or a directory on its way is
// missing, or a file stands in a directory's place (is_missing_file_error: ENOENT, ENOTDIR), which git reads as
// absent; any other failure (a link looping on itself, a directory that may not be searched) leaves the path to
// its reader, which refuses or passes it over as git does there.
function standsForGit(path: string): boolean {
  try {
    statSync(path);

    return true;
  } catch (error) {
    if (isMissing(error)) return false;

    return !isUnderFile(error);
  }
}

// The real path of the user home, the home itself where it is not there (interpolate_path with real_home).
function realHome(userHome: string): string {
  try {
    return realpathSync.native(userHome);
  } catch {
    return userHome;
  }
}

// A directory condition's pattern as git prepares it (prepare_include_condition_pattern): `~` to the user home's
// real path with the rest as spelled, `./` to the real directory of the including file (the lead git compares
// literally), a pattern rooted nowhere at any depth (git's `**/`), and a trailing slash taking everything beneath
// (git's `/**`); a glob character in the rest is refused, since this reader matches it literally where git's
// matcher would read it.
function conditionPattern(
  condition: string,
  pattern: string,
  file: string,
  userHome: string,
): ConditionPattern {
  let text = pattern;
  let lead = "";
  let anyDepth = false;
  if (text.startsWith(HOME_PREFIX)) {
    text = `${realHome(userHome)}${text.slice(1)}`;
  } else if (text.startsWith("~")) {
    throw new ConfigError(`${text} names another user's home, which this reader does not expand`);
  }
  if (text.startsWith(RELATIVE_PREFIX)) {
    lead = `${dirname(realpathSync.native(file))}/`;
    text = text.slice(RELATIVE_PREFIX.length);
  } else if (!text.startsWith("/")) {
    anyDepth = true;
  }
  // A trailing slash takes everything beneath; so does nothing left at all (`gitdir:./`, a bare `gitdir:`), where
  // git's prepared pattern ends in a slash too.
  const under = text.endsWith("/") || text === "";
  const rest = under && text !== "" ? text.slice(0, -1) : text;
  if (GLOB_CHARACTER.test(rest)) {
    throw new ConfigError(
      `includeIf "${condition}" carries a glob character, which this reader does not match`,
    );
  }

  return { lead, rest, anyDepth, under };
}

/** How one try of a directory condition came out: matched, not matched, or ended by a literal lead that differs, after which git tries no other spelling. */
type DirectoryTry = "matched" | "unmatched" | "ended";

// Whether the part of a subject after the lead matches the rest of a pattern as git's matcher reads the pattern
// git prepares: `**/X` names the directory X at any depth, `X/**` everything beneath X (X itself not), `**/X/**`
// both, `X` the directory itself; letters folded in ASCII under `/i`.
function restMatches(pattern: ConditionPattern, subject: string, caseless: boolean): boolean {
  const rest = caseless ? asciiFolded(pattern.rest) : pattern.rest;
  const text = caseless ? asciiFolded(subject) : subject;
  if (pattern.anyDepth) {
    if (pattern.under) return text.startsWith(`${rest}/`) || text.includes(`/${rest}/`);

    return text === rest || text.endsWith(`/${rest}`);
  }
  if (pattern.under) return rest === "" || text.startsWith(`${rest}/`);

  return text === rest;
}

// One try of a directory condition's pattern against `subject` (include_by_gitdir): the literal lead compared
// first, letters folded under `/i`, a difference there ending the condition; the rest literally after it.
function directoryTry(pattern: ConditionPattern, subject: string, caseless: boolean): DirectoryTry {
  const lead = caseless ? asciiFolded(pattern.lead) : pattern.lead;
  const text = caseless ? asciiFolded(subject) : subject;
  if (!text.startsWith(lead)) return "ended";

  return restMatches(pattern, subject.slice(pattern.lead.length), caseless)
    ? "matched"
    : "unmatched";
}

// Whether a directory condition holds against the subjects in order (the real path, then the spelling): the first
// match wins, a literal lead that differs ends the condition without another try, as git's does.
function directoryMatches(
  pattern: ConditionPattern,
  subjects: readonly string[],
  caseless: boolean,
): boolean {
  for (const subject of subjects) {
    const outcome = directoryTry(pattern, subject, caseless);
    if (outcome !== "unmatched") return outcome === "matched";
  }

  return false;
}

// What a directory condition of `kind` is judged against: the repository's own directory, its work tree's top
// (each real, then as spelled), or nothing for a condition git does not know.
function conditionSubjects(kind: string, context: IncludeContext): readonly string[] {
  if (GIT_DIRECTORY_CONDITIONS.has(kind)) return context.gitDirectory ?? [];
  if (WORK_TREE_CONDITIONS.has(kind)) return context.workTree ?? [];

  return [];
}

// Whether an `includeIf` condition holds (config.c include_condition_is_true): `gitdir:` and `gitdir/i:` match the
// repository's own directory, `worktree:` and `worktree/i:` its work tree's top, each against the prepared pattern
// literally; `onbranch:` HEAD's branch against a name, the branches under it with a trailing slash (git's `/**`);
// a pattern carrying a glob character is refused where git would judge it, a `hasconfig:` or `hostname:`
// condition always, and one git does not know holds for git no more than here.
function conditionHolds(
  condition: string,
  file: string,
  userHome: string,
  context: IncludeContext,
): boolean {
  const colon = condition.indexOf(":");
  const kind = colon === -1 ? condition : condition.slice(0, colon);
  const pattern = colon === -1 ? "" : condition.slice(colon + 1);
  if (REFUSED_CONDITIONS.has(kind)) {
    throw new ConfigError(`includeIf "${condition}" is a condition this reader does not judge`);
  }
  if (kind === BRANCH_CONDITION) {
    if (context.branch === undefined) return false;
    if (GLOB_CHARACTER.test(pattern)) {
      throw new ConfigError(
        `includeIf "${condition}" carries a glob character, which this reader does not match`,
      );
    }

    return pattern.endsWith("/") ? context.branch.startsWith(pattern) : context.branch === pattern;
  }

  const subjects = conditionSubjects(kind, context);
  if (subjects.length === 0) return false;

  return directoryMatches(
    conditionPattern(condition, pattern, file, userHome),
    subjects,
    kind.endsWith(CASELESS_SUFFIX),
  );
}

// The entries of the file at `path` with each include followed in place, as git reads them: `include.path`, and
// `includeIf.<condition>.path` where the condition holds; the depth git allows, refused past it.
function followed(
  path: string,
  userHome: string,
  context: IncludeContext,
  depth: number,
  unreadableAsAbsent = false,
): ConfigEntry[] {
  if (depth > INCLUDE_DEPTH) {
    throw new ConfigError(
      `exceeded maximum include depth (${INCLUDE_DEPTH}) while including ${path}`,
    );
  }
  const own = fileEntries(path, unreadableAsAbsent);
  if (own === undefined) return [];

  const base = dirname(path);
  const included = (entry: ConfigEntry): ConfigEntry[] => {
    const target = expandedPath(entry.value, base, userHome);

    return target === undefined ? [] : followed(target, userHome, context, depth + 1);
  };

  return own.flatMap((entry): ConfigEntry[] => {
    if (entry.name !== PATH_NAME) return [entry];
    if (entry.section === INCLUDE_SECTION && entry.subsection === undefined) {
      return [entry, ...included(entry)];
    }
    if (entry.section !== INCLUDE_IF_SECTION || entry.subsection === undefined) return [entry];
    if (!conditionHolds(entry.subsection, path, userHome, context)) return [entry];

    return [entry, ...included(entry)];
  });
}

/**
 * The configuration git reads for `repository` under `userHome`: the system file, then `.config/git/config` and
 * `.gitconfig` under the user home (the fence points `XDG_CONFIG_HOME` there), the repository's own, and its
 * worktree's under the format's extension, each include followed in place. `branch` is HEAD's, for an `onbranch:` condition; `systemFiles`
 * names the system scope's files, git's own place by default, for a test that lays one elsewhere.
 *
 * @throws {ConfigError} a file git's grammar refuses, or an include this reader cannot follow as git would
 */
export function gitConfiguration(
  repository: Repository | undefined,
  userHome: string,
  branch?: string,
  systemFiles: readonly string[] = SYSTEM_FILES,
): GitConfiguration {
  const context: IncludeContext = {
    gitDirectory:
      repository === undefined ? undefined : [...new Set([repository.own, repository.spelled])],
    workTree: repository === undefined ? undefined : [repository.top],
    branch,
  };
  const user = [
    ...systemFiles.flatMap((file) => followed(file, userHome, context, 0)),
    ...USER_FILES.flatMap((file) => followed(join(userHome, file), userHome, context, 0, true)),
  ];
  if (repository === undefined) return { entries: user, local: [] };

  const localFile = join(repository.common, LOCAL_FILE);
  const local = fileEntries(localFile) ?? [];
  const repositoryEntries = followed(localFile, userHome, context, 0);
  // The worktree's file is read where the repository's format turns it on, which discovery read from the common
  // file alone, as git's format check does; a user-level setting of the extension turns nothing on.
  const worktree = repository.worktreeConfig
    ? followed(join(repository.own, WORKTREE_FILE), userHome, context, 0)
    : [];

  return { entries: [...user, ...repositoryEntries, ...worktree], local };
}

/** Whether the repository's own file names an include, plain or conditional, which the harness's status reading stops at. */
export function localIncludes(configuration: GitConfiguration): boolean {
  return configuration.local.some(
    (entry) => entry.section === INCLUDE_SECTION || entry.section === INCLUDE_IF_SECTION,
  );
}

// Whether an entry is an include's path, which git reads relative to the including file.
function namesInclude(entry: ConfigEntry): boolean {
  return (
    !entry.bare &&
    entry.name === PATH_NAME &&
    (entry.section === INCLUDE_SECTION || entry.section === INCLUDE_IF_SECTION)
  );
}

// Whether an entry names a file under the user home a placement lays: an include's path, or the excludes or
// attributes file where it is spelled under the home or absolute (a relative one is relative to git's working
// directory, the tree, which the placement lays whole).
function namesHomeFile(entry: ConfigEntry): boolean {
  if (namesInclude(entry)) return true;
  if (entry.bare || entry.section !== CORE_SECTION || !USER_FILE_NAMES.has(entry.name))
    return false;

  return entry.value.startsWith("~") || entry.value.startsWith("/");
}

// The paths one configuration file names beside itself, each under the user home: the files its includes name,
// its excludes file, its attributes file, each as the spelling resolves (`~/sub/../b.conf` is `b.conf`, laid
// without `sub/`, which the fenced git's own walk through `sub` then misses); one that is no path under the home
// (outside it, or the home itself) is refused for a user-level file, which no placement can lay, and passed over
// for the repository's own, whose includes sit in the tree the placement lays whole.
function namedBeside(
  path: string,
  entries: readonly ConfigEntry[],
  userHome: string,
  userLevel: boolean,
): string[] {
  const base = dirname(path);

  return entries.filter(namesHomeFile).flatMap((entry) => {
    const target = expandedPath(entry.value, base, userHome);
    if (target === undefined) return [];
    const resolved = resolve(target);
    if (resolved !== userHome && within(userHome, resolved)) return [resolved];
    if (!userLevel) return [];

    throw new ConfigError(
      `${path} names ${entry.value}, which no placement lays under the user home ${userHome}`,
    );
  });
}

/**
 * The entries of a configuration file read for one setting (the format, the paths it names): none where it is
 * absent or git's grammar refuses it, since every reading of such a file refuses by name on its own.
 */
export function entriesOrNone(path: string): ConfigEntry[] {
  try {
    return fileEntries(path) ?? [];
  } catch (error) {
    if (error instanceof ConfigError) return [];
    throw error;
  }
}

/**
 * The paths the configuration names under `userHome`, each relative to the user home: the files the user-level
 * configuration's includes name (followed through), its excludes file, and its attributes file, and the ones the
 * repository's own configuration, and its worktree's under the format's extension, name under the home
 * (`core.excludesFile = ~/...`, an include there); what a live
 * placement lays beside the configuration files themselves, so a fenced git follows the same ones. A file git's
 * grammar refuses names none here, since every reading of it refuses by name.
 *
 * @throws {ConfigError} a user-level file names a path that is no path under the user home, which no placement can lay
 */
export function configuredUserPaths(userHome: string, repository?: Repository): string[] {
  const named = new Set<string>();
  const repositoryFiles =
    repository === undefined
      ? []
      : [
          join(repository.common, LOCAL_FILE),
          ...(repository.worktreeConfig ? [join(repository.own, WORKTREE_FILE)] : []),
        ];
  const pending = [
    ...USER_FILES.map((file) => ({ path: join(userHome, file), depth: 0, userLevel: true })),
    ...repositoryFiles.map((path) => ({ path, depth: 0, userLevel: false })),
  ];
  while (pending.length > 0) {
    const { path, depth, userLevel } = pending.pop() as (typeof pending)[number];
    const entries = entriesOrNone(path);
    for (const target of namedBeside(path, entries, userHome, userLevel)) named.add(target);
    if (depth >= INCLUDE_DEPTH) continue;

    for (const entry of entries.filter(namesInclude)) {
      const target = expandedPath(entry.value, dirname(path), userHome);
      if (target !== undefined) pending.push({ path: target, depth: depth + 1, userLevel });
    }
  }

  return [...named].map((target) => relative(userHome, target)).sort();
}
