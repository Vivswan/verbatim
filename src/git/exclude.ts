// gitignore rules through the `ignore` package, consulted in gitignore(5)'s precedence: the `.gitignore` of the
// path's own directory first and each above it after, then the repository's exclude file, then the user's excludes
// file; within a file the last matching pattern decides, and a directory a pattern excludes excludes all beneath
// it, whatever a deeper file says (dir.c prep_exclude). The library reads a file's patterns (a `!`, a trailing
// `/`, a `/` anchoring, `**`, an escape, a trailing space) and decides every form the table in
// tests/git/exclude.test.ts holds against `git check-ignore` as git does, but for the forms below, each refused by
// name with the table's input beside it: a bracket expression negated (`[!a]*`, `[^z]y`), opened by `]` (`[]e]f`),
// holding a named class (`[[:digit:]]*.tmp`, a name git does not know included), an escaped `]` (`[\\]]e`), a byte
// outside ASCII (`[\u00e9]x`), or a range out of order (`[z-a]`, `[a--]`, which the library cannot compile), each
// read as other characters than git's bytes; a `?` against a name holding a byte outside ASCII (`?.txt` against
// `\u00e9.txt`), which git matches byte by byte and the library character by character; such a byte in a pattern
// under core.ignoreCase (`\u00c9x` against `\u00e9x`), whose letters git folds in ASCII alone; an escaped letter,
// digit, or `?` (`a\\?b`, `a\\db`), which the library reads as its expression's escape; a rule ending in whitespace
// other than a space (`tab\t`, trailing spaces after it included), which git keeps and the library trims; a rule
// ending in `**/` (`a/**/`), which the library reads over files where git reads directories alone; a negation of
// nothing (`!`), which the library reads as re-including everything; and a name of dots alone (`...`), which the
// library refuses to judge.

import ignore, { type Ignore } from "ignore";
import { outsideAscii } from "../shared/fs.ts";

const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const NUL = 0x00;
const COMMENT = "#";
// A text file may open with the UTF-8 byte order mark, which git skips before reading the patterns.
const BYTE_ORDER_MARK = Buffer.from([0xef, 0xbb, 0xbf]);
// An escaped character the library reads as a regular expression's escape where git reads the character: a
// letter, a digit, or a `?`.
const ESCAPE_REFUSED = /[A-Za-z0-9?]/;
// A rule ending in whitespace other than a space (trailing spaces after it included), which git keeps and the
// library trims.
const OTHER_TRAILING_WHITESPACE = /[\t\v\f] *$/;
// A rule ending in a double star and a slash, which the library reads over files too where git reads directories.
const DOUBLE_STAR_SLASH_END = "**/";
// A character the library's own grammar reads as more than itself, escaped in a rule this module composes.
const LIBRARY_SPECIAL = /[\\*?[\]]/g;

/** A pattern form, or one against a name, the library decides otherwise than git: refused by name. */
export class ExcludeRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExcludeRefusal";
  }
}

// The lines of an ignore file's bytes as git reads them: the byte order mark skipped, each line's carriage return
// cut, the rule ended at a NUL (git reads each as a C string), decoded as UTF-8 (a name outside it is refused
// before any rule is consulted).
function linesOf(text: Uint8Array): string[] {
  const lines: string[] = [];
  let from = Buffer.from(text.subarray(0, BYTE_ORDER_MARK.length)).equals(BYTE_ORDER_MARK)
    ? BYTE_ORDER_MARK.length
    : 0;
  while (from <= text.length) {
    let end = text.indexOf(LINE_FEED, from);
    if (end === -1) end = text.length;
    const cut = end > from && text[end - 1] === CARRIAGE_RETURN ? end - 1 : end;
    const nul = text.subarray(from, cut).indexOf(NUL);
    lines.push(Buffer.from(text.subarray(from, nul === -1 ? cut : from + nul)).toString("utf8"));
    from = end + 1;
  }

  return lines;
}

/** One character of a rule as git's parser reads it: escaped by a backslash before it, or as it stands. */
interface Token {
  readonly char: string;
  readonly escaped: boolean;
}

// A rule's characters with their escape state: a backslash escapes the character after it (one ending the rule
// stands as itself).
function tokensOf(rule: string): Token[] {
  const tokens: Token[] = [];
  for (let at = 0; at < rule.length; at += 1) {
    const char = rule[at] as string;
    if (char === "\\" && at + 1 < rule.length) {
      tokens.push({ char: rule[at + 1] as string, escaped: true });
      at += 1;
    } else {
      tokens.push({ char, escaped: false });
    }
  }

  return tokens;
}

/** A bracket expression's members as git reads them: the tokens between its brackets, and whether a `]` opened it (a member to git, the end to the library); nothing where it never closes, which matches nothing in both. */
interface BracketMembers {
  readonly members: readonly Token[];
  readonly openedByBracket: boolean;
}

// The members of the bracket expression opening at `open` (an unescaped `[`), after a leading `!` or `^`.
function bracketMembers(tokens: readonly Token[], open: number): BracketMembers | undefined {
  let at = open + 1;
  const first = tokens[at];
  const openedByBracket = first !== undefined && !first.escaped && first.char === "]";
  if (openedByBracket) at += 1;
  const members: Token[] = [];
  for (; at < tokens.length; at += 1) {
    const token = tokens[at] as Token;
    if (!token.escaped && token.char === "]") return { members, openedByBracket };
    members.push(token);
  }

  return undefined;
}

// Whether a range among `members` has its ends out of order, which the library cannot compile or reads as nothing
// where git reads the end.
function rangeOutOfOrder(members: readonly Token[]): boolean {
  for (let index = 1; index + 1 < members.length; index += 1) {
    const dash = members[index] as Token;
    if (dash.escaped || dash.char !== "-") continue;
    if ((members[index - 1] as Token).char > (members[index + 1] as Token).char) return true;
  }

  return false;
}

// The form of the bracket expression opening at `open` (an unescaped `[`) that the library reads otherwise than
// git, where it is of one: negated, opened by `]`, holding an escaped `]`, a named class, a byte outside ASCII, or
// a range whose ends are out of order.
function bracketForm(tokens: readonly Token[], open: number): string | undefined {
  const first = tokens[open + 1];
  if (first !== undefined && !first.escaped && (first.char === "!" || first.char === "^")) {
    return "a negated bracket expression";
  }
  const read = bracketMembers(tokens, open);
  if (read === undefined) return undefined;
  if (read.openedByBracket) return "a bracket expression opened by `]`";
  const { members } = read;
  if (members.some((token) => token.escaped && token.char === "]")) {
    return "a bracket expression holding an escaped `]`";
  }
  const named = members.some(
    (token, index) => !token.escaped && token.char === "[" && members[index + 1]?.char === ":",
  );
  if (named) return "a bracket expression holding a named class";
  if (outsideAscii(members.map((token) => token.char).join(""))) {
    return "a bracket expression holding a byte outside ASCII, one character to the library";
  }

  return rangeOutOfOrder(members) ? "a bracket range out of order" : undefined;
}

// The form among a rule's tokens the library reads otherwise than git: an escape it reads as its expression's, or
// a bracket expression of the forms above.
function tokenForm(tokens: readonly Token[]): string | undefined {
  for (const [index, token] of tokens.entries()) {
    if (token.escaped) {
      if (ESCAPE_REFUSED.test(token.char)) return "an escaped letter, digit, or `?`";
      continue;
    }
    if (token.char === "[") {
      const form = bracketForm(tokens, index);
      if (form !== undefined) return form;
    }
  }

  return undefined;
}

// The form of a rule the library decides otherwise than git, where it is of one: a negation of nothing, trailing
// whitespace git keeps, a double star and a slash at the end, an escape the library reads as its own, a bracket
// expression of the forms above, and under `ignoreCase` any byte outside ASCII.
function refusedForm(rule: string, ignoreCase: boolean): string | undefined {
  if (rule === "!") return "a negation of nothing";
  if (OTHER_TRAILING_WHITESPACE.test(rule)) return "whitespace other than a space at its end";
  if (rule.endsWith(DOUBLE_STAR_SLASH_END)) return "a double star and a slash at its end";
  const form = tokenForm(tokensOf(rule));
  if (form !== undefined) return form;
  if (ignoreCase && outsideAscii(rule)) {
    return "a byte outside ASCII under core.ignoreCase, whose letters git folds in ASCII alone";
  }

  return undefined;
}

// Whether a rule holds a `?` git's parser reads as the wildcard, which the library matches by character.
function anyCharacter(rule: string): boolean {
  return tokensOf(rule).some((token) => !token.escaped && token.char === "?");
}

/** The directories above `path` inside the tree, nearest the top first. */
export function directoriesAbove(path: string): string[] {
  const parts = path.split("/");

  return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join("/"));
}

/**
 * The rules of one ignore file: the directory under the tree it stands in (`base`, `""` at the top and outside the
 * tree), the file itself for a refusal's name, and the library's matcher over its patterns.
 */
export class PatternList {
  readonly base: string;
  private readonly file: string;
  private readonly rules: readonly string[];
  private readonly ignoreCase: boolean;
  private readonly matcher: Ignore;
  private readonly anyCharacter: boolean;
  // The matcher with the directories above one path re-included, keyed by the path's parent under the base: the
  // library infers a path's verdict from a directory above it that its own rules exclude, where git's parent rule
  // runs over every list (a deeper file may have re-included that directory), so the path is judged on its own.
  private readonly unrooted = new Map<string, Ignore>();

  constructor(rules: readonly string[], base: string, ignoreCase: boolean, file: string) {
    this.rules = rules;
    this.base = base;
    this.ignoreCase = ignoreCase;
    this.file = file;
    this.matcher = ignore({ ignorecase: ignoreCase }).add(rules);
    this.anyCharacter = rules.some(anyCharacter);
  }

  // The matcher judging a path under `parent` (relative to the base) on the path's own patterns alone.
  private matcherUnder(parent: string): Ignore {
    const known = this.unrooted.get(parent);
    if (known !== undefined) return known;

    // The directories' names escaped for the library's grammar, so a bracket or a star in one is the character.
    const above = [...directoriesAbove(parent), parent].map(
      (directory) => `!/${directory.replace(LIBRARY_SPECIAL, "\\$&")}/`,
    );
    const made = ignore({ ignorecase: this.ignoreCase }).add([...this.rules, ...above]);
    this.unrooted.set(parent, made);

    return made;
  }

  /**
   * What this list says of `path` (from the tree's top, under the base), a directory or not: excluded where its
   * last matching pattern is positive, re-included where negated, nothing where none matches.
   *
   * @throws {ExcludeRefusal} a `?` of the list against a name holding a byte outside ASCII, or a name the library
   *   refuses to judge
   */
  verdict(path: string, isDirectory: boolean): boolean | undefined {
    const under = this.base === "" ? path : path.slice(this.base.length + 1);
    const subject = isDirectory ? `${under}/` : under;
    if (this.anyCharacter && outsideAscii(subject)) {
      throw new ExcludeRefusal(
        `${path} holds a byte outside ASCII and ${this.file} holds a ?, which git matches byte by byte and the ignore library by character`,
      );
    }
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
      if (error instanceof RangeError) {
        throw new ExcludeRefusal(
          `${path} is a name of dots alone, which the ignore library refuses to judge`,
        );
      }
      throw error;
    }
  }
}

/**
 * The rules of an ignore file's bytes at `base` (the directory under the tree the file stands in, `""` at the top
 * and outside the tree), letters folded under `ignoreCase`; blank and `#` lines are none, as git reads them.
 *
 * @throws {ExcludeRefusal} a rule is of a form the library decides otherwise than git
 */
export function patternList(
  text: Uint8Array,
  base: string,
  ignoreCase: boolean,
  file: string,
): PatternList {
  const rules = linesOf(text).filter((line) => line !== "" && !line.startsWith(COMMENT));
  for (const rule of rules) {
    const refused = refusedForm(rule, ignoreCase);
    if (refused !== undefined) {
      throw new ExcludeRefusal(
        `${file} holds ${JSON.stringify(rule)}, ${refused}, which the ignore library reads otherwise than git`,
      );
    }
  }

  try {
    return new PatternList(rules, base, ignoreCase, file);
  } catch (error) {
    // A rule the library cannot compile into its expression is one it reads otherwise than git.
    if (error instanceof SyntaxError) {
      throw new ExcludeRefusal(
        `${file} holds a rule the ignore library cannot compile (${error.message}), which git reads`,
      );
    }
    throw error;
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
   * @throws {ExcludeRefusal} a rule consulted is one the library decides otherwise than git for this path
   */
  excluded(path: string, isDirectory: boolean): boolean {
    if (path === "") return false;
    const above = directoriesAbove(path);
    const parent = above[above.length - 1];
    if (parent !== undefined && this.excludedDirectory(parent)) return true;

    return this.across(path, isDirectory) === true;
  }
}
