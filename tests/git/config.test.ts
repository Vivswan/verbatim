// Git's configuration grammar, held against `git config` on files git itself reads: quoted and dotted
// subsections, a `]` inside a quoted one, a variable on the header's line, bare names, escapes and continuations,
// inline comments, integers as booleans; the precedence of the system file, the user-level files, the
// repository's, and its worktree's; an include followed where its condition is a plain directory or branch, and
// refused where the reader cannot judge it; and the files a user-level configuration names beside itself. git
// reads these files for the harness, so git is the oracle here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { attempt } from "es-toolkit";
import {
  booleanOf,
  type ConfigEntry,
  ConfigError,
  configuredUserPaths,
  gitConfiguration,
  integerOf,
  isKey,
  LARGEST_INT,
  lastValue,
  leadingRewrites,
  localIncludes,
  remoteUrls,
  rewritesOf,
  unenumeratedKeys,
  userGitPaths,
} from "../../src/git/config.ts";
import { configuredRepository, repositoryAt } from "../../src/git/repository.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";
import {
  committedRepository,
  git,
  gitEnv,
  initRepository,
  rewrittenRepository,
  scratchRepositories,
} from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

const GRAMMAR = [
  "# a comment",
  "[Core] bare = false ; a variable on the header's line",
  '\tquoted = "a # not a comment"  ',
  '\tescaped = "tab\\there" and\\',
  "  continued",
  "\tlead = \\",
  "   led",
  "\tflag",
  "\ttrail\t",
  '\tquotedspace = all ""',
  "\tnulled = Demo\u0000Foo",
  '[remote   "spaced"]',
  "\tfetch = +refs/heads/*:refs/remotes/spaced/*",
  '[remote "Ori]gin"]',
  "\turl = https://example.com/octocat/example.git",
  "[branch.Main]",
  "\tmerge = refs/heads/main",
  '[filter "lfs"]',
  "\tclean = git-lfs clean -- %f",
  "",
].join("\n");

// `git config --file <path> --list` as a map of key to its last value, a bare name as an empty value.
function gitList(path: string): Map<string, string> {
  const listed = execFileSync("git", ["config", "--file", path, "--list"], {
    env: gitEnv(tmpdir()),
    encoding: "utf8",
  });

  return new Map(
    listed
      .trimEnd()
      .split("\n")
      .map((line) => {
        const equals = line.indexOf("=");

        return equals === -1 ? [line, ""] : [line.slice(0, equals), line.slice(equals + 1)];
      }),
  );
}

// `git config <key>` at `tree` under `home`, trimmed; an empty string for a bare name.
function gitValue(tree: string, home: string, key: string): string {
  return execFileSync("git", ["config", key], {
    cwd: tree,
    env: gitEnv(home),
    encoding: "utf8",
  }).replace(/\n$/, "");
}

// What `run` throws, so a refusal's class and detail are held on the one throw; a call that throws nothing fails.
function thrown(run: () => unknown): Error {
  const [error] = attempt(run);
  if (!(error instanceof Error)) throw new Error("the call threw nothing");

  return error;
}

test(
  [
    "the grammar reads as git lists it: section and name case folded, a quoted subsection kept with its",
    "`]`, a dotted one folded, a bare name empty, a variable on the header's line, quotes, escapes, a",
    "continuation (its leading whitespace gone while the value is empty), and inline comments",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-config-"));
    writeFileSync(join(scratch.path, ".gitconfig"), GRAMMAR);
    const { entries } = gitConfiguration(undefined, scratch.path, undefined, []);
    const listed = gitList(join(scratch.path, ".gitconfig"));

    const spelled = new Map(
      entries.map((entry) => [
        entry.subsection === undefined
          ? `${entry.section}.${entry.name}`
          : `${entry.section}.${entry.subsection}.${entry.name}`,
        entry.value,
      ]),
    );
    expect(spelled).toEqual(listed);
    expect(lastValue(entries, "core.bare")).toBe("false");
    expect(lastValue(entries, "core.escaped")).toBe("tab\there and  continued");
    expect(lastValue(entries, "core.lead")).toBe("led");
    expect(lastValue(entries, "core.trail")).toBe("");
    expect(lastValue(entries, "core.quotedspace")).toBe("all ");
    expect(lastValue(entries, "core.nulled")).toBe("Demo");
    expect(lastValue(entries, "remote.spaced.fetch")).toBe("+refs/heads/*:refs/remotes/spaced/*");
    expect(lastValue(entries, "Remote.Ori]gin.URL")).toBe(
      "https://example.com/octocat/example.git",
    );
    expect(lastValue(entries, "remote.origin.url")).toBeUndefined();
    expect(lastValue(entries, "core.flag")).toBe("");
    expect(booleanOf(entries, "core.bare", true)).toBe(false);
    expect(booleanOf(entries, "core.flag", false)).toBe(true);
    expect(
      isKey(
        { section: "filter", subsection: "lfs", name: "clean", value: "", bare: false },
        "filter.lfs.clean",
      ),
    ).toBe(true);
  },
);

test("a boolean reads as git_parse_maybe_bool reads it: the words, any integer in git's grammar (hex, octal, a unit letter, leading whitespace, git's int range with its negative end) non-zero as true, anything else refused", () => {
  const entry = (value: string) => [
    { section: "core", subsection: undefined, name: "x", value, bare: false },
  ];
  for (const [value, expected] of [
    ["yes", true],
    ["On", true],
    ["0", false],
    ["", false],
    ["2", true],
    ["-1", true],
    ["0x10", true],
    ["00", false],
    ["1k", true],
    [" 0", false],
    ["\t1", true],
    ["-2g", true],
    ["-2147483648", true],
  ] as const) {
    expect(booleanOf(entry(value), "core.x", false)).toBe(expected);
  }
  for (const value of ["maybe", "2g", "2147483648", "-2147483649"]) {
    expect(() => booleanOf(entry(value), "core.x", false)).toThrow(ConfigError);
  }
  // Every entry under the key is read: a refused one before a valid one refuses.
  expect(() => booleanOf([...entry("maybe"), ...entry("true")], "core.x", false)).toThrow(
    ConfigError,
  );
  expect(integerOf("010")).toBe(8);
  expect(integerOf("0x1F")).toBe(31);
  expect(integerOf("2m")).toBe(2 * 1024 * 1024);
  expect(integerOf("08")).toBeUndefined();
  expect(integerOf("2g")).toBe(2 * 1024 ** 3);
  expect(integerOf("2g", LARGEST_INT)).toBeUndefined();
  expect(integerOf("-2g", LARGEST_INT)).toBe(-(2 ** 31));
});

test("a malformed file is refused as git refuses it: a bad line, an unclosed quote, an unknown escape, a broken header, whitespace inside plain brackets, a comment after a bare name; a name before any section lists under none, as git lists it", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-config-bad-"));
  writeFileSync(join(scratch.path, ".gitconfig"), "loose = value\n[core]\n\tbare = false\n");
  const { entries } = gitConfiguration(undefined, scratch.path, undefined, []);
  expect(entries[0]).toEqual({
    section: "",
    subsection: undefined,
    name: "loose",
    value: "value",
    bare: false,
  });
  expect(lastValue(entries, "loose")).toBeUndefined();
  expect(gitList(join(scratch.path, ".gitconfig")).get("loose")).toBe("value");
  for (const text of [
    "[core]\n\t= value\n",
    '[core]\n\tname = "open\n',
    "[core]\n\tname = \\q\n",
    "[[[\n",
    "[ user ]\n\tname = X\n",
    "[core ]\n\tbare = false\n",
    "[status]\n\tbranch # enabled\n",
    "[status]\n\tbranch ; c\n",
    '[includeIf"onbranch:main"]\n\tpath = x\n',
  ]) {
    writeFileSync(join(scratch.path, ".gitconfig"), text);
    expect(() => gitConfiguration(undefined, scratch.path, undefined, [])).toThrow(ConfigError);
    expect(() =>
      execFileSync("git", ["config", "--file", join(scratch.path, ".gitconfig"), "--list"], {
        env: gitEnv(scratch.path),
        stdio: "ignore",
      }),
    ).toThrow();
  }
});

test(
  [
    "the scopes stack as git's do: the XDG file under the home file under the repository's under its",
    "worktree's, each include followed in place, a home-relative gitdir condition with its slash and a",
    "rootless pattern matched as git matches them, a glob character in a condition and a hasconfig or",
    "hostname condition refused, an unknown condition passed over, a byte order mark skipped",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-scopes-"));
    const { repository, linked, git } = scratchRepositories(scratch.path);
    mkdirSync(join(scratch.path, ".config", "git"), { recursive: true });
    writeFileSync(
      join(scratch.path, ".config", "git", "config"),
      "[user]\n\tname = From XDG\n\temail = xdg@example.com\n",
    );
    writeFileSync(join(scratch.path, "work.inc"), "[user]\n\tname = From Work\n");
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      '[user]\n\tname = From Home\n[includeIf "gitdir:~/"]\n\tpath = work.inc\n[includeIf "gitdir:/elsewhere/"]\n\tpath = missing.inc\n',
    );
    const found = repositoryAt(repository);
    if (found === undefined) throw new Error("no repository");
    const read = (tree: string): string | undefined => {
      const at = repositoryAt(tree);
      if (at === undefined) throw new Error(`no repository at ${tree}`);

      return lastValue(gitConfiguration(at, scratch.path, undefined, []).entries, "user.name");
    };

    expect(read(repository)).toBe("From Work");
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));

    git("-C", repository, "config", "user.name", "From Repository");
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));
    expect(read(linked)).toBe(gitValue(linked, scratch.path, "user.name"));

    // The worktree's file speaks under the extension in the repository's own file alone: set in the user-level
    // configuration it turns nothing on.
    writeFileSync(join(repository, ".git", "config.worktree"), "[user]\n\tname = From Worktree\n");
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      "[user]\n\tname = From Home\n[extensions]\n\tworktreeConfig = true\n",
    );
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));
    expect(read(repository)).toBe("From Repository");
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      '[user]\n\tname = From Home\n[includeIf "gitdir:~/"]\n\tpath = work.inc\n[includeIf "gitdir:/elsewhere/"]\n\tpath = missing.inc\n',
    );
    git("-C", repository, "config", "extensions.worktreeConfig", "true");
    expect(read(repository)).toBe("From Worktree");
    git("-C", linked, "config", "--worktree", "user.name", "From Worktree");
    expect(read(linked)).toBe(gitValue(linked, scratch.path, "user.name"));
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));
    expect(localIncludes(gitConfiguration(found, scratch.path, undefined, []))).toBe(false);

    git("-C", repository, "config", "include.path", join(scratch.path, "work.inc"));
    expect(localIncludes(gitConfiguration(found, scratch.path, undefined, []))).toBe(true);
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));

    git("-C", repository, "config", "--unset", "include.path");
    git("-C", repository, "config", "--unset", "user.name");
    git("-C", repository, "config", "--unset", "extensions.worktreeConfig");
    rmSync(join(repository, ".git", "config.worktree"));
    const conditions: readonly [condition: string, expected: string][] = [
      ["gitdir:repository/", "From Work"],
      ["gitdir:repository", "Base"],
      ["gitdir:repositor/", "Base"],
      ["worktree:/elsewhere/", "Base"],
      ["unknown:thing", "Base"],
    ];
    for (const [condition, expected] of conditions) {
      writeFileSync(
        join(scratch.path, ".gitconfig"),
        `[user]\n\tname = Base\n[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect([
        condition,
        read(repository),
        gitValue(repository, scratch.path, "user.name"),
      ]).toEqual([condition, expected, expected]);
    }
    for (const condition of ["hasconfig:remote.*.url:example", "hostname:*"]) {
      writeFileSync(
        join(scratch.path, ".gitconfig"),
        `[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect(() => read(repository)).toThrow(/does not judge/);
    }
    // A glob character in a condition refuses by name: git's matcher would read it, this reader matches literally.
    for (const condition of [
      "gitdir:**/repository/",
      "gitdir:*/",
      "gitdir:**/.git",
      "gitdir:~/[w]ork/",
    ]) {
      writeFileSync(
        join(scratch.path, ".gitconfig"),
        `[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect(() => read(repository)).toThrow(/glob character/);
    }
    // An include under a file is absent (git reads ENOTDIR as missing); one under git's installation prefix
    // refuses by name, since no file tells the reader the prefix.
    writeFileSync(join(scratch.path, "flatfile"), "x\n");
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      "[user]\n\tname = Base\n[include]\n\tpath = flatfile/missing\n",
    );
    expect([read(repository), gitValue(repository, scratch.path, "user.name")]).toEqual([
      "Base",
      "Base",
    ]);
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      "[user]\n\tname = Base\n[include]\n\tpath = %(prefix)/etc/gitconfig\n",
    );
    expect(() => read(repository)).toThrow(/installation prefix/);
    // A format version below -1 leaves the worktree file on for the configuration (format.worktree_config is
    // kept) while the discovery's override from it is skipped.
    writeFileSync(join(scratch.path, ".gitconfig"), "[user]\n\tname = Base\n");
    git("-C", repository, "config", "core.repositoryformatversion", "-2");
    git("-C", repository, "config", "extensions.worktreeConfig", "true");
    git("-C", repository, "config", "--worktree", "user.name", "Example");
    expect([read(repository), gitValue(repository, scratch.path, "user.name")]).toEqual([
      "Example",
      "Example",
    ]);
    git("-C", repository, "config", "--worktree", "--unset", "user.name");
    git("-C", repository, "config", "--unset", "extensions.worktreeConfig");
    git("-C", repository, "config", "core.repositoryformatversion", "0");
    writeFileSync(join(scratch.path, ".gitconfig"), "\uFEFF[user]\n\tname = After Mark\n");
    expect(read(repository)).toBe("After Mark");
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));
    // The include is followed where its line stands: a key the including file sets after it wins over the
    // included file's.
    writeFileSync(
      join(scratch.path, ".gitconfig"),
      "[include]\n\tpath = work.inc\n[user]\n\tname = After Include\n",
    );
    expect(read(repository)).toBe("After Include");
    expect(read(repository)).toBe(gitValue(repository, scratch.path, "user.name"));
  },
);

test(
  [
    "a gitdir condition names the directory itself without a slash and everything under it with one, is",
    "read case-blind under gitdir/i, does not match through a link in the home (git compares the real",
    "path), takes `./` from the including file's directory; a worktree condition names the work tree's",
    "top the same way; an onbranch condition names the branch or, with a slash, the branches under it,",
    "and refuses a glob character by name",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-conditions-"));
    const home = join(scratch.path, "home");
    mkdirSync(join(home, "work"), { recursive: true });
    const linkedHome = join(scratch.path, "linked-home");
    symlinkSync(home, linkedHome);
    const { repository: elsewhere } = scratchRepositories(scratch.path);
    const work = join(home, "work", "repository");
    execFileSync("git", ["init", "-q", "-b", "main", work], { env: gitEnv(home) });
    writeFileSync(join(home, "work.inc"), "[user]\n\tname = Matched\n");
    const read = (tree: string, userHome: string): string | undefined => {
      const at = repositoryAt(tree);
      if (at === undefined) throw new Error(`no repository at ${tree}`);

      return lastValue(gitConfiguration(at, userHome, "main", []).entries, "user.name");
    };
    const oracle = (tree: string, userHome: string): string =>
      execFileSync("git", ["config", "user.name"], {
        cwd: tree,
        env: gitEnv(userHome),
        encoding: "utf8",
      }).trim();
    const cases: readonly [condition: string, tree: string, userHome: string][] = [
      ["gitdir:~/work/", work, home],
      ["gitdir:~/work", work, home],
      ["gitdir:~/work/repository/.git", work, home],
      ["gitdir:~/work/repository/.git/", work, home],
      ["gitdir/i:~/WORK/", work, home],
      ["gitdir:~/work/", elsewhere, home],
      ["gitdir:~/work/", work, linkedHome],
      ["gitdir:./work/", work, home],
      ["gitdir:./work/repository/.git", work, home],
      ["gitdir:./other/", work, home],
      ["worktree:~/work/repository", work, home],
      ["worktree:~/work/repository/", work, home],
      ["worktree:~/work/", work, home],
      ["worktree/i:~/WORK/REPOSITORY", work, home],
      ["worktree:~/work/", elsewhere, home],
      ["onbranch:main", work, home],
      ["onbranch:main/", work, home],
      ["onbranch:ma", work, home],
      ["gitdir:./", work, home],
      ["gitdir:", work, home],
      ["worktree:./", work, home],
      ["worktree:", work, home],
      ["gitdir:./", elsewhere, home],
    ];
    for (const [condition, tree, userHome] of cases) {
      writeFileSync(
        join(home, ".gitconfig"),
        `[user]\n\tname = Base\n[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect([condition, read(tree, userHome)]).toEqual([condition, oracle(tree, userHome)]);
    }
    // A branch pattern with a glob character refuses by name where a branch stands to judge it.
    for (const condition of ["onbranch:ma*", "onbranch:[m]ain", "onbranch:m?in"]) {
      writeFileSync(
        join(home, ".gitconfig"),
        `[user]\n\tname = Base\n[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect(() => read(work, home)).toThrow(/glob character/);
    }

    // A `.git` that is a link elsewhere: git tries the git directory's real path, then its spelling under the
    // tree, so a condition naming either matches.
    const moved = join(home, "moved.gitdir");
    renameSync(join(work, ".git"), moved);
    symlinkSync(moved, join(work, ".git"));
    for (const condition of [
      `gitdir:${join(work, ".git")}`,
      `gitdir:${work}/`,
      `gitdir:${moved}`,
      `gitdir:${moved}/`,
    ]) {
      writeFileSync(
        join(home, ".gitconfig"),
        `[user]\n\tname = Base\n[includeIf "${condition}"]\n\tpath = work.inc\n`,
      );
      expect([condition, read(work, home)]).toEqual([condition, oracle(work, home)]);
    }
    writeFileSync(
      join(home, ".gitconfig"),
      `[user]\n\tname = Base\n[includeIf "gitdir:${join(work, ".git")}"]\n\tpath = work.inc\n`,
    );
    expect(read(work, home)).toBe("Matched");
    // A `./` pattern's literal lead is compared against the real path first: where the real git directory sits
    // under the including file's directory git goes on to the spelling, and where it sits outside, the lead
    // differs and git tries no other spelling.
    writeFileSync(
      join(home, ".gitconfig"),
      '[user]\n\tname = Base\n[includeIf "gitdir:./work/repository/.git"]\n\tpath = work.inc\n',
    );
    expect(read(work, home)).toBe(oracle(work, home));
    expect(read(work, home)).toBe("Matched");
    const outside = join(scratch.path, "outside.gitdir");
    rmSync(join(work, ".git"));
    renameSync(moved, outside);
    symlinkSync(outside, join(work, ".git"));
    expect(read(work, home)).toBe(oracle(work, home));
    expect(read(work, home)).toBe("Base");
    // A gitfile's target is resolved before any condition is judged, so a link in its path is no spelling.
    const viaFile = join(home, "work", "via-file");
    mkdirSync(viaFile);
    execFileSync("git", ["init", "-q", "-b", "main", viaFile], { env: gitEnv(home) });
    const realGitdir = join(home, "real.gitdir");
    renameSync(join(viaFile, ".git"), realGitdir);
    symlinkSync(realGitdir, join(home, "link"));
    writeFileSync(join(viaFile, ".git"), "gitdir: ../../link\n");
    writeFileSync(
      join(home, ".gitconfig"),
      '[user]\n\tname = Base\n[includeIf "gitdir:~/link"]\n\tpath = work.inc\n',
    );
    expect(read(viaFile, home)).toBe(oracle(viaFile, home));
    expect(read(viaFile, home)).toBe("Base");

    // A `./` pattern's literal lead is counted in bytes, so a directory name outside ASCII leaves the rest of the
    // pattern to the matcher whole.
    const accented = join(scratch.path, "\u00e9\u00e9[");
    mkdirSync(join(accented, "tree"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main", join(accented, "tree")], {
      env: gitEnv(accented),
    });
    writeFileSync(join(accented, "work.inc"), "[user]\n\tname = Matched\n");
    writeFileSync(
      join(accented, ".gitconfig"),
      '[user]\n\tname = Base\n[includeIf "gitdir:./tree/"]\n\tpath = work.inc\n',
    );
    expect(read(join(accented, "tree"), accented)).toBe(oracle(join(accented, "tree"), accented));
    expect(read(join(accented, "tree"), accented)).toBe("Matched");

    // A path a configuration names is walked as the kernel walks it: a `..` after a link goes through the link.
    const walked = join(home, "work", "walked");
    execFileSync("git", ["init", "-q", "-b", "main", walked], { env: gitEnv(home) });
    mkdirSync(join(home, "real", "sub"), { recursive: true });
    writeFileSync(join(home, "real", "identity"), "[user]\n\tname = Actual\n");
    writeFileSync(join(home, "identity"), "[user]\n\tname = Other\n");
    symlinkSync(join(home, "real", "sub"), join(home, "alias"));
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Base\n");
    execFileSync("git", ["-C", walked, "config", "include.path", "../../../alias/../identity"], {
      env: gitEnv(home),
    });
    expect(read(walked, home)).toBe(oracle(walked, home));
    expect(read(walked, home)).toBe("Actual");

    // A nested include's relative path hangs off the including file as spelled (a link), not its target.
    mkdirSync(join(home, "sub"));
    writeFileSync(join(home, "sub", "one"), "[include]\n\tpath = other\n");
    symlinkSync(join(home, "sub", "one"), join(home, "onelink"));
    writeFileSync(join(home, "other"), "[user]\n\tname = Sibling\n");
    writeFileSync(join(home, "sub", "other"), "[user]\n\tname = Target\n");
    writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = Base\n[include]\n\tpath = onelink\n");
    execFileSync("git", ["-C", walked, "config", "--unset", "include.path"], { env: gitEnv(home) });
    expect(read(walked, home)).toBe(oracle(walked, home));
    expect(read(walked, home)).toBe("Sibling");

    // The two user-level files are read past a permission refusal, as git reads them.
    execFileSync("git", ["-C", walked, "config", "user.name", "Local"], { env: gitEnv(home) });
    chmodSync(join(home, ".gitconfig"), 0o000);
    try {
      expect(read(walked, home)).toBe(oracle(walked, home));
      expect(read(walked, home)).toBe("Local");
    } finally {
      chmodSync(join(home, ".gitconfig"), 0o644);
    }
  },
);

test("the system file reads first, under the user-level and the repository's own, as git reads it from the place GIT_CONFIG_SYSTEM names for the oracle", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-system-"));
  const { repository, env, git } = scratchRepositories(scratch.path);
  const system = join(scratch.path, "system.gitconfig");
  writeFileSync(system, "[user]\n\tname = From System\n[core]\n\tquotePath = false\n");
  const found = repositoryAt(repository);
  if (found === undefined) throw new Error("no repository");
  const read = (key: string): string | undefined =>
    lastValue(gitConfiguration(found, scratch.path, undefined, [system]).entries, key);
  const gitRead = (key: string): string =>
    execFileSync("git", ["config", key], {
      cwd: repository,
      env: { ...env, GIT_CONFIG_NOSYSTEM: "0", GIT_CONFIG_SYSTEM: system },
      encoding: "utf8",
    }).trim();

  expect(read("user.name")).toBe("From System");
  expect(read("user.name")).toBe(gitRead("user.name"));
  expect(read("core.quotePath")).toBe(gitRead("core.quotePath"));
  writeFileSync(join(scratch.path, ".gitconfig"), "[user]\n\tname = From Home\n");
  expect(read("user.name")).toBe(gitRead("user.name"));
  expect(read("user.name")).toBe("From Home");
  git("-C", repository, "config", "user.name", "From Repository");
  expect(read("user.name")).toBe(gitRead("user.name"));
  expect(
    gitConfiguration(found, scratch.path, undefined, [join(scratch.path, "absent")]).entries.length,
  ).toBeGreaterThan(0);
});

test("a repository with no configuration file reads as none, and a file that is a directory refuses by name", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-onbranch-"));
  const bare = join(scratch.path, "placeholder");
  mkdirSync(join(bare, ".git", "objects"), { recursive: true });
  mkdirSync(join(bare, ".git", "refs"));
  writeFileSync(join(bare, ".git", "HEAD"), "ref: refs/heads/main\n");
  const placeholder = repositoryAt(bare);
  if (placeholder === undefined) throw new Error("no placeholder repository");
  expect(gitConfiguration(placeholder, join(scratch.path, "nowhere"), undefined, []).local).toEqual(
    [],
  );

  mkdirSync(join(scratch.path, ".gitconfig"));
  expect(() => gitConfiguration(placeholder, scratch.path, undefined, [])).toThrow(
    /no regular file|cannot be read/,
  );
});

test("the files a user-level configuration names beside itself are listed under the home, an include followed through; one outside the home refuses by name; an excludes or attributes file spelled relative is the tree's and goes unlisted", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-named-"));
  mkdirSync(join(scratch.path, ".config", "git"), { recursive: true });
  writeFileSync(
    join(scratch.path, ".config", "git", "config"),
    "[core]\n\tattributesFile = ~/attributes\n",
  );
  writeFileSync(
    join(scratch.path, ".gitconfig"),
    "[include]\n\tpath = work.inc\n[core]\n\texcludesFile = ~/ignore-everywhere\n",
  );
  writeFileSync(
    join(scratch.path, "work.inc"),
    '[includeIf "gitdir:~/work/"]\n\tpath = deeper/more.inc\n',
  );
  // A named file is listed where it stands; one nothing stands at is absent to git and lays nothing.
  expect(configuredUserPaths(scratch.path)).toEqual(["work.inc"]);
  writeFileSync(join(scratch.path, "attributes"), "* text\n");
  writeFileSync(join(scratch.path, "ignore-everywhere"), "*\n");
  mkdirSync(join(scratch.path, "deeper"));
  writeFileSync(join(scratch.path, "deeper", "more.inc"), "[user]\n\tname = Deeper\n");
  expect(configuredUserPaths(scratch.path)).toEqual([
    "attributes",
    "deeper/more.inc",
    "ignore-everywhere",
    "work.inc",
  ]);

  writeFileSync(
    join(scratch.path, ".gitconfig"),
    "[core]\n\texcludesFile = rules\n\tattributesFile = ./attrs\n",
  );
  expect(configuredUserPaths(scratch.path)).toEqual(["attributes"]);

  // The repository's own configuration names files under the home too; its includes elsewhere are the tree's.
  const { repository } = scratchRepositories(scratch.path);
  const found = repositoryAt(repository);
  if (found === undefined) throw new Error("no repository");
  writeFileSync(join(scratch.path, ".other-ignore"), "*.tmp\n");
  writeFileSync(join(scratch.path, "workignore"), "*.log\n");
  writeFileSync(
    join(repository, ".git", "config"),
    `${readFileSync(join(repository, ".git", "config"), "utf8")}[core]\n\texcludesFile = ~/.other-ignore\n[include]\n\tpath = /elsewhere/local.inc\n`,
  );
  expect(configuredUserPaths(scratch.path, found)).toEqual([".other-ignore", "attributes"]);
  // The worktree's own file speaks for the placement under the format's extension.
  execFileSync("git", ["-C", repository, "config", "extensions.worktreeConfig", "true"], {
    env: gitEnv(scratch.path),
  });
  writeFileSync(
    join(repository, ".git", "config.worktree"),
    "[core]\n\texcludesFile = ~/workignore\n",
  );
  const extended = repositoryAt(repository);
  if (extended === undefined) throw new Error("no repository");
  expect(configuredUserPaths(scratch.path, extended)).toEqual([
    ".other-ignore",
    "attributes",
    "workignore",
  ]);

  // A linked include is listed as spelled, the name the configuration refers to under the laid home.
  writeFileSync(join(scratch.path, "real"), "[user]\n\tname = Included\n");
  symlinkSync(join(scratch.path, "real"), join(scratch.path, "alias"));
  writeFileSync(
    join(scratch.path, ".gitconfig"),
    "[user]\n\tname = Base\n[include]\n\tpath = alias\n",
  );
  expect(configuredUserPaths(scratch.path)).toEqual(["alias", "attributes"]);
  // A file outside the home that stands there is one no placement can lay: refused by name. One nothing stands
  // at is absent to git and lays nothing.
  using elsewhere = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-elsewhere-"));
  const outside = join(elsewhere.path, "outside.ignore");
  writeFileSync(outside, "*.bak\n");
  writeFileSync(join(scratch.path, ".gitconfig"), `[core]\n\texcludesFile = ${outside}\n`);
  const outsideRefusal = thrown(() => configuredUserPaths(scratch.path));
  expect(outsideRefusal).toBeInstanceOf(ConfigError);
  expect(outsideRefusal.message).toContain(outside);
  writeFileSync(
    join(scratch.path, ".gitconfig"),
    "[core]\n\texcludesFile = /nonexistent/elsewhere\n",
  );
  expect(configuredUserPaths(scratch.path)).toEqual(["attributes"]);
  writeFileSync(join(scratch.path, ".gitconfig"), "[[[\n");
  expect(configuredUserPaths(scratch.path)).toEqual(["attributes"]);

  // A `..` in the spelling resolves before the home check: a user-level include reaching outside the home refuses
  // by name (the placement's home threw on the unresolved `../` before), a repository-level file there is passed
  // over, one staying inside is listed as it resolves, and one resolving to the home itself, with or without a
  // trailing slash, is no file under the home (the slash kept the home's own path through the check before, listed
  // as the empty name).
  const above = join("..", basename(elsewhere.path), "above.inc");
  writeFileSync(join(elsewhere.path, "above.inc"), "[user]\n\tname = Above\n");
  writeFileSync(join(scratch.path, ".gitconfig"), `[include]\n\tpath = ${above}\n`);
  const aboveRefusal = thrown(() => configuredUserPaths(scratch.path));
  expect(aboveRefusal).toBeInstanceOf(ConfigError);
  expect(aboveRefusal.message).toContain(above);
  writeFileSync(join(scratch.path, ".gitconfig"), "");
  writeFileSync(
    join(repository, ".git", "config"),
    `${readFileSync(join(repository, ".git", "config"), "utf8")}[core]\n\tattributesFile = ~/${above}\n`,
  );
  expect(configuredUserPaths(scratch.path, found)).toEqual([".other-ignore", "attributes"]);
  mkdirSync(join(scratch.path, "sub"));
  writeFileSync(join(scratch.path, "b.conf"), "[user]\n\tname = Collapsed\n");
  writeFileSync(join(scratch.path, ".gitconfig"), "[include]\n\tpath = ~/sub/../b.conf\n");
  expect(configuredUserPaths(scratch.path)).toEqual(["attributes", "b.conf"]);
  for (const spelling of ["~/sub/..", "~/sub/../"]) {
    writeFileSync(join(scratch.path, ".gitconfig"), `[include]\n\tpath = ${spelling}\n`);
    const refusal = thrown(() => configuredUserPaths(scratch.path));
    expect(refusal, spelling).toBeInstanceOf(ConfigError);
    expect(refusal.message, spelling).toContain(spelling);
  }
});

// The remotes' fetch urls and the rewrites leading them, under a user home whose configuration rewrites two
// prefixes of unequal length, one to another host: both are listed for the url they lead (git applies the longest,
// which the layer composes no answer to), a rewrite the repository's own file declares applies as `git ls-remote
// --get-url` prints it, a remote no prefix leads lists none; the gate takes the plain fetch refspec and names a
// push refspec, which git reads (the oracle: `ls-remote --get-url` prints the url under both).
test("the remotes' fetch urls and the rewrites leading them read as git does: one leading rewrite prints as ls-remote --get-url does, two are both listed, a plain fetch refspec passes the gate and a push refspec is named", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-remotes-"));
  const home = join(scratch.path, "home");
  const tree = join(scratch.path, "tree");
  mkdirSync(home);
  writeFileSync(
    join(home, ".gitconfig"),
    [
      '[url "https://example.com/"]',
      "\tinsteadOf = example:",
      '[url "https://octocat.example.com/"]',
      "\tinsteadOf = example:octocat/",
      "",
    ].join("\n"),
  );
  initRepository(tree, home);
  git(tree, home, ["remote", "add", "origin", "example:octocat/Example.git"]);
  git(tree, home, ["remote", "add", "upstream", "git@example.com:octocat/Upstream.git"]);
  git(tree, home, ["config", "--add", "remote.upstream.url", "example:octocat/Second.git"]);
  git(tree, home, ["remote", "add", "mirror", "mirror:Example.git"]);
  git(tree, home, ["config", "url.https://mirror.example.com/.insteadOf", "mirror:"]);
  const repository = repositoryAt(tree);
  if (repository === undefined) throw new Error(`no repository at ${tree}`);
  const entriesOf = (): ConfigEntry[] => [
    ...gitConfiguration(repository, home, undefined, []).entries,
  ];
  const rewrites = rewritesOf(entriesOf());
  const remotes = remoteUrls(entriesOf());

  expect([...remotes.keys()].sort()).toEqual(["mirror", "origin", "upstream"]);
  expect(remotes.get("upstream")).toEqual([
    "git@example.com:octocat/Upstream.git",
    "example:octocat/Second.git",
  ]);
  expect(leadingRewrites("example:octocat/Example.git", rewrites)).toEqual([
    { base: "https://example.com/", prefix: "example:" },
    { base: "https://octocat.example.com/", prefix: "example:octocat/" },
  ]);
  expect(leadingRewrites("git@example.com:octocat/Upstream.git", rewrites)).toEqual([]);
  const [lead] = leadingRewrites("mirror:Example.git", rewrites);
  if (lead === undefined) throw new Error("no rewrite leads the mirror remote");
  expect(`${lead.base}${"mirror:Example.git".slice(lead.prefix.length)}`).toBe(
    git(tree, home, ["ls-remote", "--get-url", "--", "mirror"]),
  );
  expect(unenumeratedKeys(entriesOf())).toEqual([]);

  // The oracle: whether git's remote reading prints the url.
  const remoteRead = (): boolean => {
    try {
      git(tree, home, ["ls-remote", "--get-url", "--", "origin"]);
    } catch {
      return false;
    }

    return true;
  };
  git(tree, home, ["config", "remote.origin.fetch", "refs/heads/main:refs/remotes/origin/main"]);
  expect([unenumeratedKeys(entriesOf()), remoteRead()]).toEqual([[], true]);
  git(tree, home, ["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
  git(tree, home, ["config", "remote.origin.push", "HEAD"]);
  expect([unenumeratedKeys(entriesOf()), remoteRead()]).toEqual([["remote.origin.push"], true]);
  git(tree, home, ["config", "--unset", "remote.origin.push"]);
});

// A live placement lays the files `userGitPaths` names and nothing else of the home, so a fenced git reads its
// configuration only where the list carries the file (measured: a rewrite in a user home the placement left out
// never reached the fenced origin). git itself names the files it read (`config --show-origin`), so every one
// under the home must be on the list, the excludes file a configuration names once.
test("the git files a placement lays under the user home cover every file git reads its configuration from there, an included one too, and name each once", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-user-paths-"));
  const home = join(scratch.path, "home");
  const tree = join(scratch.path, "tree");
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, "notes.txt"), "the note\n");
  rewrittenRepository(home, tree, { commit: true });
  appendFileSync(
    join(home, ".gitconfig"),
    "[core]\n\texcludesFile = ~/.config/git/ignore\n[include]\n\tpath = extra\n",
  );
  writeFileSync(join(home, "extra"), "[user]\n\tname = Extra\n");
  mkdirSync(join(home, ".config", "git"), { recursive: true });
  writeFileSync(join(home, ".config", "git", "ignore"), "*.bak\n");
  const paths = userGitPaths(home, repositoryAt(tree));
  const prefix = `file:${home}/`;
  const read = git(tree, home, ["config", "--show-origin", "--list"])
    .split("\n")
    .map((line) => line.split("\t")[0] as string)
    .filter((origin) => origin.startsWith(prefix))
    .map((origin) => origin.slice(prefix.length));

  expect(new Set(read)).toEqual(new Set([".gitconfig", "extra"]));
  expect(paths).toEqual(expect.arrayContaining([...new Set(read)]));
  expect(new Set(paths).size).toBe(paths.length);
  expect(paths.filter((path) => path === ".config/git/ignore")).toHaveLength(1);
});

// A fence shows the tree at the claimed workspace, where the harness's git judges a conditional include; the
// reader reads the include where the claim says, not where the tree stands on this host (a fenced status once
// printed an untracked file the live one, under an include on the claimed `.git`, left out).
test("the shared reader judges an includeIf gitdir condition at the claimed workspace, reads the host's place where the workspace is the tree, and refuses a git directory outside a tree a fence shows elsewhere", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-claim-"));
  const home = join(scratch.path, "home");
  mkdirSync(home);
  const tree = committedRepository(home);
  writeFileSync(
    join(home, ".gitconfig"),
    '[includeIf "gitdir:/claimed/project/.git"]\n\tpath = quiet\n',
  );
  writeFileSync(join(home, "quiet"), "[status]\n\tshowUntrackedFiles = no\n");
  const untracked = (placement: Parameters<typeof configuredRepository>[0]): string | undefined => {
    const read = configuredRepository(placement);
    if (read.kind !== "read") throw new Error(JSON.stringify(read));

    return lastValue(read.configuration.entries, "status.showUntrackedFiles");
  };

  expect(untracked({ tree, workspace: "/claimed/project", userHome: home })).toBe("no");
  expect(untracked({ tree, workspace: tree, userHome: home })).toBeUndefined();
  const linked = join(scratch.path, "linked");
  git(tree, home, ["worktree", "add", "-q", linked]);
  expect(untracked({ tree: linked, workspace: linked, userHome: home })).toBeUndefined();
  expect(
    configuredRepository({ tree: linked, workspace: "/claimed/linked", userHome: home }),
  ).toMatchObject({
    kind: "refused",
    state: expect.stringContaining("git directory outside the tree"),
  });
  // An include or an excludes file named under the claim is a file the fenced git finds in the laid tree and this
  // reader would read on the host: refused by name; the host's own reading stands.
  appendFileSync(join(home, ".gitconfig"), "[include]\n\tpath = /claimed/project/extra\n");
  expect(
    configuredRepository({ tree, workspace: "/claimed/project", userHome: home }),
  ).toMatchObject({
    kind: "refused",
    state: expect.stringContaining("under the claimed workspace"),
  });
  writeFileSync(join(home, ".gitconfig"), "[core]\n\texcludesFile = /claimed/project/.ignore\n");
  expect(
    configuredRepository({ tree, workspace: "/claimed/project", userHome: home }),
  ).toMatchObject({
    kind: "refused",
    state: expect.stringContaining("core.excludesfile names a file under the claimed workspace"),
  });
  expect(configuredRepository({ tree, workspace: tree, userHome: home })).toMatchObject({
    kind: "read",
  });
});
