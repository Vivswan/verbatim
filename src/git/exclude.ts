// gitignore rules through the `ignore` package, consulted in gitignore(5)'s precedence: the `.gitignore` of the
// path's own directory first and each above it after, then the repository's exclude file, then the user's excludes
// file; within a file the last matching pattern decides, and a directory a pattern excludes excludes all beneath
// it, whatever a deeper file says (dir.c prep_exclude). The library reads the file's text as git does (a byte order
// mark skipped by this reader, a carriage return, a comment, a blank line, trailing spaces, an escape, a `!`, a
// trailing `/`, a `/` anchoring, `**`, a bracket expression) and decides every form the table in
// tests/git/exclude.test.ts holds against `git check-ignore` as git does, over one unit per byte: git matches
// bytes where the library matches characters, so the file's bytes and every name reach the library with each byte
// outside ASCII as one character of its own (a `?` or a bracket expression then counts what git counts, and
// core.ignoreCase folds ASCII letters alone, as git folds them). A rule ends at a NUL, as git reads each as a C
// string. What stays refused by name is the library's own: a rule it cannot compile, and a name it refuses to
// judge (`..`).

import ignore, { type Ignore } from "ignore";

const LINE_FEED = 0x0a;
const NUL = 0x00;
// A text file may open with the UTF-8 byte order mark, which git skips before reading the patterns.
const BYTE_ORDER_MARK = Buffer.from([0xef, 0xbb, 0xbf]);
// The character standing for byte 0x80, each byte above it the character as far above: a private use range the
// library's own grammar gives no meaning (its sentinels sit at U+E000 and U+E001).
const UNIT_BASE = 0xf700 - 0x80;
// A character the library's own grammar reads as more than itself, escaped in a rule this module composes.
const LIBRARY_SPECIAL = /[\\*?[\]]/g;

/** A rule the library cannot compile, or a name it refuses to judge: refused by name. */
export class ExcludeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExcludeRefusal";
  }
}

// `bytes` one character each: a byte of ASCII as itself, a byte outside it as the character standing for it.
function units(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte < 0x80 ? byte : UNIT_BASE + byte);

  return text;
}

// A name's UTF-8 bytes one character each.
function unitsOf(name: string): string {
  return units(Buffer.from(name, "utf8"));
}

// An ignore file's bytes as the library reads them for git: the byte order mark skipped, each line cut at its NUL,
// the rest (carriage returns, comments, blank lines, trailing spaces) left to the library, which reads them as git
// does.
function rulesText(text: Uint8Array): string {
  const lines: string[] = [];
  let from = Buffer.from(text.subarray(0, BYTE_ORDER_MARK.length)).equals(BYTE_ORDER_MARK)
    ? BYTE_ORDER_MARK.length
    : 0;
  while (from <= text.length) {
    let end = text.indexOf(LINE_FEED, from);
    if (end === -1) end = text.length;
    const line = text.subarray(from, end);
    const nul = line.indexOf(NUL);
    lines.push(units(nul === -1 ? line : line.subarray(0, nul)));
    from = end + 1;
  }

  return lines.join("\n");
}

// The library's refusals named for the reader: a rule it cannot compile (a SyntaxError, at the list's making or at
// a first match, since it compiles as it matches), a name it refuses to judge (a RangeError).
function refusalOf(
  error: unknown,
  file: string,
  path: string | undefined,
): ExcludeRefusal | undefined {
  if (error instanceof SyntaxError) {
    return new ExcludeRefusal(
      `${file} holds a rule the ignore library cannot compile (${error.message}), which git reads`,
    );
  }
  if (error instanceof RangeError && path !== undefined) {
    return new ExcludeRefusal(`${path} is a name the ignore library refuses to judge`);
  }

  return undefined;
}

/** The directories above `path` inside the tree, nearest the top first. */
export function directoriesAbove(path: string): string[] {
  const parts = path.split("/");

  return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * The rules of one ignore file's bytes: the directory under the tree it stands in (`base`, `""` at the top and
 * outside the tree), the file itself for a refusal's name, and the library's matcher over its text, letters folded
 * under `ignoreCase`.
 */
export class PatternList {
  readonly base: string;
  private readonly file: string;
  private readonly ignoreCase: boolean;
  private readonly matcher: Ignore;
  // The matcher with the directories above one path re-included (the file's parsed rules, then the re-inclusions),
  // keyed by the path's parent under the base: the library infers a path's verdict from a directory above it that
  // its own rules exclude, where git's parent rule runs over every list (a deeper file may have re-included that
  // directory), so the path is judged on its own.
  private readonly unrooted = new Map<string, Ignore>();

  /** @throws {ExcludeRefusal} a rule the library cannot compile */
  constructor(bytes: Uint8Array, base: string, ignoreCase: boolean, file: string) {
    this.base = base;
    this.ignoreCase = ignoreCase;
    this.file = file;
    try {
      this.matcher = ignore({ ignorecase: ignoreCase }).add(rulesText(bytes));
    } catch (error) {
      throw refusalOf(error, file, undefined) ?? error;
    }
  }

  // The matcher judging a path under `parent` (relative to the base, in units) on the path's own patterns alone.
  private matcherUnder(parent: string): Ignore {
    const known = this.unrooted.get(parent);
    if (known !== undefined) return known;

    // The directories' names escaped for the library's grammar, so a bracket or a star in one is the character.
    const above = [...directoriesAbove(parent), parent].map(
      (directory) => `!/${directory.replace(LIBRARY_SPECIAL, "\\$&")}/`,
    );
    const made = ignore({ ignorecase: this.ignoreCase }).add(this.matcher).add(above);
    this.unrooted.set(parent, made);

    return made;
  }

  /**
   * What this list says of `path` (from the tree's top, under the base), a directory or not: excluded where its
   * last matching pattern is positive, re-included where negated, nothing where none matches.
   *
   * @throws {ExcludeRefusal} a rule the library cannot compile, or a name it refuses to judge
   */
  verdict(path: string, isDirectory: boolean): boolean | undefined {
    const under = unitsOf(this.base === "" ? path : path.slice(this.base.length + 1));
    const subject = isDirectory ? `${under}/` : under;
    const parent = under.slice(0, Math.max(0, under.lastIndexOf("/")));
    try {
      const matcher =
        parent !== "" && this.matcher.ignores(`${parent}/`)
          ? this.matcherUnder(parent)
          : this.matcher;
      const { ignored, unignored } = matcher.test(subject);
      if (ignored) return true;

      return unignored ? false : undefined;
    } catch (error) {
      throw refusalOf(error, this.file, path) ?? error;
    }
  }
}

/** Where the rules come from: the `.gitignore` of a directory under the tree (none where it has none), and the lists outside the tree in the order git consults them. */
export interface RuleSources {
  perDirectory(directory: string): PatternList | undefined;
  readonly beyondTree: readonly PatternList[];
}

/**
 * The rules as git consults them for a path: the lists in precedence, the last match deciding, and a directory a
 * positive pattern matches excluding every path beneath it before any list is read for them.
 */
export class ExcludeRules {
  private readonly excludedDirectories = new Map<string, boolean>();
  private readonly sources: RuleSources;

  constructor(sources: RuleSources) {
    this.sources = sources;
  }

  // The verdict on `path` across the lists in git's order: the `.gitignore` files of the directories above it,
  // deepest first, then those beyond the tree; nothing where no pattern matches.
  private across(path: string, isDirectory: boolean): boolean | undefined {
    const levels = ["", ...directoriesAbove(path)].reverse();
    for (const level of levels) {
      const verdict = this.sources.perDirectory(level)?.verdict(path, isDirectory);
      if (verdict !== undefined) return verdict;
    }
    for (const list of this.sources.beyondTree) {
      const verdict = list.verdict(path, isDirectory);
      if (verdict !== undefined) return verdict;
    }

    return undefined;
  }

  // Whether `directory` or one above it is matched by a positive pattern, which excludes all beneath it.
  private excludedDirectory(directory: string): boolean {
    const known = this.excludedDirectories.get(directory);
    if (known !== undefined) return known;

    const above = directoriesAbove(directory);
    const parent = above[above.length - 1];
    const excluded =
      (parent !== undefined && this.excludedDirectory(parent)) ||
      this.across(directory, true) === true;
    this.excludedDirectories.set(directory, excluded);

    return excluded;
  }

  /**
   * Whether git excludes `path` (from the tree's top, never the top itself), a directory or not.
   *
   * @throws {ExcludeRefusal} a rule consulted is one the library cannot compile, or the name one it refuses to
   *   judge
   */
  excluded(path: string, isDirectory: boolean): boolean {
    if (path === "") return false;
    const above = directoriesAbove(path);
    const parent = above[above.length - 1];
    if (parent !== undefined && this.excludedDirectory(parent)) return true;

    return this.across(path, isDirectory) === true;
  }
}
