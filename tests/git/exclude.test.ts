// The ignore library held against git's own: every pattern form gitignore(5) gives (a negation, a directory, a
// rooted path, a basename, `**` at each place and right after a literal, a bracket class and its negation, a
// named class and names git does not know, an escaped space and `#` and `!` and `*`, a trailing space and a
// trailing tab, a byte order mark, a NUL inside a rule) each in a file of its own against paths that exercise it,
// and lists of several for the last-match and the re-inclusion rules, every verdict compared with
// `git check-ignore`, under letter case kept and folded. A subject is asked as a file and as a directory, each
// without a slash in a tree where it stands as that (a missing path is a file to check-ignore, which no
// directory-only pattern matches), so git resolves its kind as the untracked walk does (a trailing slash would
// ask for the empty name inside the directory instead, which `*` matches), and never opens with a `:`, which
// check-ignore reads as pathspec magic and strips (`:]y` would be asked as `]y`). The reader hands the library the
// file's bytes one unit each, so every row here holds the reader's verdict to git's; a refusal is the library's own
// (a rule it cannot compile, a name it refuses to judge), and no row earns one. git is the oracle: the harness
// prints its listing.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ignore from "ignore";
import { ExcludeRefusal, ExcludeRules, PatternList } from "../../src/git/exclude.ts";
import { CHILD_CAP, scaled } from "../helpers/host/constants.ts";
import { gitEnv } from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

const CAP = scaled(60_000);

// Each pattern alone, with the paths it is meant to decide; every pattern is also held against every path.
const PATTERNS: readonly string[] = [
  "[!a]*",
  "[[:digit:]]*.tmp",
  "?.txt",
  "foo**",
  "/bar**",
  "dir**/b",
  "/sub**/x",
  "/ab**c",
  "d/e**/f",
  "/lit**/**/z",
  "*.log",
  "!keep.log",
  "build/",
  "/top",
  "doc/*.md",
  "**/deep",
  "a/**/b",
  "[A-C]x",
  "esc\\ aped",
  "\\#hash",
  "\\!bang",
  "trail ",
  "tab\t",
  "[[:upper:]]u",
  "[^z]y",
  "q[]",
  "q[",
  "dir1/**",
  "**/x/y",
  "lit*eral",
  "lit\\*eral",
  "a?c",
  "*[.]o",
  "*.py[cod]",
  "[[:space:]]s",
  "[[:punct:]]p",
  "[[:alpha:]][[:alnum:]]n",
  "[[:xdigit:]]h",
  "[[:cntrl:]]c",
  "[[:print:]]r",
  "[[:graph:]]g",
  "[[:blank:]]b",
  "[[:lower:]]l",
  "[[:bogus:]]z",
  "[a-]d",
  "[]e]f",
  "[\\]]e",
  "[a\\-c]b",
  "[\u00e9]x",
  "nested/*/",
  "\uFEFF*.bom",
  "\u00c9x",
  "[[:__proto__:]]",
  "[[:constructor:]]",
  "x\u0000b",
  "[[:toString:]]y",
  "[a--]",
  "[z-a]",
  "a/**/",
  "a\\?b",
  "a\\db",
  "a\\nb",
  "a\\wb",
  "a\\.b",
  "a\\\\b",
  "a\\-b",
  "tab\t ",
  "sub/\\\\[!a]",
  "a/**/ ",
  "build/ ",
];

// Lists of several patterns: the last matching one decides, and a negation re-includes a path alone, never what
// stands beneath an excluded directory.
const LISTS: readonly (readonly string[])[] = [
  ["*.log", "!keep.log", "temp*", "!temp.txt", "/top", "sub/", "!sub/", "build/"],
  ["*.txt", "!a/b"],
  ["*.log", "!logs"],
  ["*", "!/src"],
  ["*", "!/src", "!/src/**"],
  ["a/b", "!a"],
  ["/dist/", "!*.keep"],
  ["*", "!"],
  ["*", "! "],
];

const PATHS: readonly string[] = [
  "a",
  "b",
  "c",
  "1.tmp",
  "x.tmp",
  "a.txt",
  "\u00e9.txt",
  "foo/bar/baz",
  "foobar",
  "bar/x/y",
  "barn",
  "bar",
  "dir/q/b",
  "dir/b",
  "dirx/b",
  "sub/x",
  "sub/a/x",
  "subway/x",
  "ab/c",
  "abzc",
  "abc",
  "d/e/f",
  "d/ex/f",
  "d/e/g/f",
  "lit/z",
  "lit/a/z",
  "litx/z",
  "app.log",
  "keep.log",
  "build/out",
  "sub/build/out",
  "top",
  "sub/top",
  "doc/a.md",
  "doc/sub/a.md",
  "deep",
  "x/deep",
  "a/b",
  "a/x/b",
  "a/x/y/b",
  "a/b/c.txt",
  "Ax",
  "Dx",
  "esc aped",
  "#hash",
  "!bang",
  "trail",
  "trail ",
  "tab",
  "tab\t",
  "Uu",
  "uu",
  "zy",
  "ay",
  "\u00e9y",
  "q[]",
  "q[",
  "q",
  "dir1/f",
  "dir1/g/h",
  "x/y",
  "p/x/y",
  "x/y/z",
  "literal",
  "lit123eral",
  "lit*eral",
  "a/c",
  "a\u00e9c",
  "f.o",
  "fxo",
  "a.py",
  "a.pyc",
  "a.pyo",
  "a.pyd",
  " s",
  "\ts",
  "ss",
  ".p",
  "pp",
  "a1n",
  "11n",
  "fh",
  "gh",
  "\u0001c",
  "cc",
  "~r",
  "\u007fr",
  " g",
  "!g",
  " b",
  "\tb",
  "xl",
  "Xl",
  "bogusz",
  "ad",
  "-d",
  "]f",
  "ef",
  "]e",
  "a-c",
  "x:]",
  "x:]y",
  "x:]z",
  "nested/one",
  "nested/one/two",
  "a.bom",
  "\u00e9x",
  "\u00c9x",
  "temp.txt",
  "temp.log",
  "sub",
  "x",
  "xb",
  "[y",
  "logs",
  "logs/x.log",
  "src",
  "src/x",
  "src/x/y",
  "dist/x.keep",
  "dist/y",
  "x.keep",
  "-",
  "~",
  "!",
  "z",
  "a?b",
  "axb",
  "adb",
  "a5b",
  "anb",
  "atb",
  "a.b",
  "a\\b",
  "a-b",
  "sub/\\b",
  "tab\t ",
];

/** One verdict: the subject (a directory spelled with a slash here) and whether it is ignored, or the reader's refusal. */
type Verdict = readonly [subject: string, ignored: boolean | "refused"];

/** The two trees a subject is asked in: one where nothing stands (a file to check-ignore), one where every path is a directory. */
interface Trees {
  readonly files: string;
  readonly dirs: string;
}

// The subjects of every path, as a file and as a directory.
function subjects(): string[] {
  return PATHS.flatMap((path) => [path, `${path}/`]);
}

// git's verdict on every path under `tree`'s rules, from one `check-ignore` over them all: a path whose last
// matching pattern is not negated is ignored; the output's exit code names an error, not a verdict.
function checkIgnore(tree: string, home: string): boolean[] {
  // check-ignore exits 1 where no path is ignored, which is a verdict and no failure; 128 names an error.
  let printed: Buffer;
  try {
    printed = execFileSync(
      "git",
      ["check-ignore", "--verbose", "--non-matching", "--stdin", "-z"],
      {
        cwd: tree,
        env: gitEnv(home),
        input: Buffer.from(`${PATHS.join("\0")}\0`, "utf8"),
        encoding: "buffer",
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  } catch (error) {
    const failed = error as { status?: number; stdout?: Buffer };
    if (failed.status !== 1 || failed.stdout === undefined) throw error;
    printed = failed.stdout;
  }
  const fields = printed.toString("utf8").split("\0");
  const verdicts: boolean[] = [];
  for (let at = 0; at + 3 < fields.length; at += 4) {
    const [source, , pattern, path] = fields.slice(at, at + 4) as [string, string, string, string];
    expect(path).toBe(PATHS[verdicts.length] as string);
    verdicts.push(source !== "" && !pattern.startsWith("!"));
  }
  // A short output would otherwise read as an undefined verdict on the last subjects.
  expect(verdicts).toHaveLength(PATHS.length);

  return verdicts;
}

// git's verdict on every subject: each path as a file (in the tree where nothing stands) and as a directory (in
// the tree where it is one).
function gitVerdicts(trees: Trees, home: string): Verdict[] {
  const files = checkIgnore(trees.files, home);
  const dirs = checkIgnore(trees.dirs, home);

  return PATHS.flatMap((path, at): Verdict[] => [
    [path, files[at] as boolean],
    [`${path}/`, dirs[at] as boolean],
  ]);
}

// What a reading gives, or the reader's refusal by name.
function refusable(read: () => boolean): boolean | "refused" {
  try {
    return read();
  } catch (error) {
    if (error instanceof ExcludeRefusal) return "refused";
    throw error;
  }
}

// The reader's verdict on every subject under `text` as the top-level `.gitignore`.
function readerVerdicts(text: string, ignoreCase: boolean): Verdict[] {
  const file = ".gitignore";
  let rules: ExcludeRules | undefined;
  try {
    const list = new PatternList(Buffer.from(text, "utf8"), "", ignoreCase, file);
    rules = new ExcludeRules({
      perDirectory: (directory) => (directory === "" ? list : undefined),
      beyondTree: [],
    });
  } catch (error) {
    if (!(error instanceof ExcludeRefusal)) throw error;
  }
  const held = rules;

  return PATHS.flatMap((path): Verdict[] => [
    [path, held === undefined ? "refused" : refusable(() => held.excluded(path, false))],
    [`${path}/`, held === undefined ? "refused" : refusable(() => held.excluded(path, true))],
  ]);
}

// The library's own verdicts on every subject, with none of the reader's refusals: what grounds each refusal; a
// text the library cannot compile is no verdict at all, which differs from git's everywhere.
function libraryVerdicts(text: string, ignoreCase: boolean): (boolean | undefined)[] {
  try {
    const rules = ignore({ ignorecase: ignoreCase }).add(text);

    return subjects().map((subject) => rules.ignores(subject));
  } catch (error) {
    if (error instanceof SyntaxError) return subjects().map(() => undefined);
    throw error;
  }
}

// One text as the top-level `.gitignore` of both trees: the reader's verdicts are git's, or refusals grounded in a
// library verdict that differs from git's somewhere on the table.
function holdText(trees: Trees, home: string, text: string, ignoreCase: boolean): void {
  for (const tree of Object.values(trees)) writeFileSync(join(tree, ".gitignore"), text);
  const expected = gitVerdicts(trees, home);
  const read = readerVerdicts(text, ignoreCase);
  const held = expected.map(
    ([subject, ignored], at): Verdict => [
      subject,
      read[at]?.[1] === "refused" ? "refused" : ignored,
    ],
  );
  expect([text, ignoreCase, read]).toEqual([text, ignoreCase, held]);
  if (read.some(([, ignored]) => ignored === "refused")) {
    const library = libraryVerdicts(text, ignoreCase);
    const differs = expected.some(([, ignored], at) => library[at] !== ignored);
    expect(differs ? "" : `ungrounded refusal of ${JSON.stringify(text)}`).toBe("");
  }
}

test(
  [
    "every pattern form, alone and in lists, decides as git's check-ignore decides it, a file or a directory,",
    "letter case kept and folded, or the reader refuses it by name where the library's own verdict differs",
    "from git's",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-exclude-"));
    const home = scratch.path;
    const trees: Trees = { files: join(home, "files"), dirs: join(home, "dirs") };
    for (const tree of Object.values(trees)) {
      execFileSync("git", ["init", "-q", tree], { env: gitEnv(home) });
    }
    for (const path of PATHS) mkdirSync(join(trees.dirs, path), { recursive: true });
    const texts = [
      ...PATTERNS.map((pattern) => `${pattern}\n`),
      ...LISTS.map((list) => `${list.join("\n")}\n`),
    ];

    for (const ignoreCase of [false, true]) {
      for (const tree of Object.values(trees)) {
        execFileSync("git", ["-C", tree, "config", "core.ignoreCase", String(ignoreCase)], {
          env: gitEnv(home),
        });
      }
      for (const text of texts) holdText(trees, home, text, ignoreCase);
    }
  },
  CAP,
);
