// The short status the reader composes, held against `git status --short --ignore-submodules=dirty` on
// repositories git itself builds: every entry kind the index and HEAD tell, the index flags, the untracked walk's
// directory rules, the quoting of a path, the ignore files at each precedence under git's letter case, the mode
// bits, submodules, the branch header, and the settings that reshape the listing; and the states the reader names
// and refuses, each seen to differ from the matrix's own reading. git is the oracle: the harness prints its output.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitConfiguration } from "../../src/git/config.ts";
import { recentCommits } from "../../src/git/history.ts";
import { type Repository, repositoryAt } from "../../src/git/repository.ts";
import { type StatusCommand, type StatusOutcome, shortStatus } from "../../src/git/status.ts";
import { CHILD_CAP, scaled } from "../helpers/host/constants.ts";
import { committedRepository, git, gitEnv } from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

// The short form as Claude Code runs it, the repository's own filters switched off and the branch header printed:
// what the reader's lines are held to git's output under; the command a porcelain reader asks for is tested apart.
const SHORT_COMMAND: StatusCommand = { disabledFilters: "repository", branchHeader: "printed" };

const REPOSITORY_CAP = scaled(60_000);

// git's own short status at `tree` under `home`, the lines as the harness reads them.
function gitShort(tree: string, home: string): string[] {
  const printed = execFileSync(
    "git",
    ["-c", "color.status=false", "status", "--short", "--ignore-submodules=dirty"],
    { cwd: tree, env: gitEnv(home), encoding: "utf8" },
  );

  return printed === "" ? [] : printed.replace(/\n$/, "").split("\n");
}

// The repository at `tree`, which the test lays.
function found(tree: string): Repository {
  const repository = repositoryAt(tree);
  if (repository === undefined) throw new Error(`no repository at ${tree}`);

  return repository;
}

// The reader's outcome at `tree` under `home`, the system scope empty, under the short form's command unless said.
async function read(
  tree: string,
  home: string,
  command: StatusCommand = SHORT_COMMAND,
): Promise<StatusOutcome> {
  const repository = repositoryAt(tree);
  if (repository === undefined) throw new Error(`no repository at ${tree}`);

  return shortStatus(
    repository,
    gitConfiguration(repository, home, undefined, []),
    home,
    repository.top,
    command,
  );
}

async function lines(tree: string, home: string): Promise<readonly string[]> {
  const outcome = await read(tree, home);
  if (outcome.kind !== "lines") throw new Error(`${tree}: ${JSON.stringify(outcome)}`);

  return outcome.lines;
}

async function refusal(tree: string, home: string): Promise<string> {
  const outcome = await read(tree, home);
  if (outcome.kind !== "refused")
    throw new Error(`${tree} was not refused: ${JSON.stringify(outcome)}`);

  return outcome.state;
}

// The reader's lines held to git's at `tree`.
async function same(tree: string, home: string): Promise<readonly string[]> {
  const read = await lines(tree, home);
  expect(read).toEqual(gitShort(tree, home));

  return read;
}

test(
  [
    "every entry kind reads as git prints it: a clean tree, modified, staged, both, added, added then",
    "modified, untracked files, a collapsed directory, a file under a tracked directory, a nested",
    "repository with files or empty, a link, an empty directory, and the byte order",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-status-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    await same(tree, home);

    writeFileSync(join(tree, "b.txt"), "b\n");
    mkdirSync(join(tree, "sub"));
    writeFileSync(join(tree, "sub", "tracked.txt"), "t\n");
    git(tree, home, ["add", "b.txt", "sub/tracked.txt"]);
    git(tree, home, ["commit", "-q", "-m", "more"], "2026-01-02T10:00:00Z");
    await same(tree, home);

    writeFileSync(join(tree, "notes.txt"), "probe notes\nmore\n");
    writeFileSync(join(tree, "b.txt"), "b2\n");
    git(tree, home, ["add", "b.txt"]);
    writeFileSync(join(tree, "b.txt"), "b3\n");
    writeFileSync(join(tree, "new.txt"), "n\n");
    git(tree, home, ["add", "new.txt"]);
    writeFileSync(join(tree, "added-modified.txt"), "am\n");
    git(tree, home, ["add", "added-modified.txt"]);
    writeFileSync(join(tree, "added-modified.txt"), "am2\n");
    writeFileSync(join(tree, "zebra.txt"), "z\n");
    mkdirSync(join(tree, "loose", "deep"), { recursive: true });
    writeFileSync(join(tree, "loose", "deep", "f.txt"), "f\n");
    writeFileSync(join(tree, "sub", "new.txt"), "n\n");
    mkdirSync(join(tree, "nested"));
    git(join(tree, "nested"), home, ["init", "-q"]);
    writeFileSync(join(tree, "nested", "n.txt"), "n\n");
    mkdirSync(join(tree, "empty-nested"));
    git(join(tree, "empty-nested"), home, ["init", "-q"]);
    symlinkSync("notes.txt", join(tree, "link"));
    mkdirSync(join(tree, "empty"));
    const listed = await same(tree, home);
    expect(listed).toContain("MM b.txt");
    expect(listed).toContain("AM added-modified.txt");
    expect(listed).toContain("A  new.txt");
    expect(listed).toContain("?? loose/");
    expect(listed).toContain("?? sub/new.txt");
    expect(listed).toContain("?? nested/");
    expect(listed).toContain("?? empty-nested/");
    expect(listed).toContain("?? link");
    expect(listed.indexOf("?? zebra.txt")).toBe(listed.length - 1);

    git(tree, home, ["config", "status.showUntrackedFiles", "all"]);
    const all = await same(tree, home);
    expect(all).toContain("?? loose/deep/f.txt");
    expect(all).toContain("?? nested/");
  },
  REPOSITORY_CAP,
);

test(
  "a deletion reads as git prints it: from the tree, from the index, from both, added then deleted, dropped from the index yet left in the tree (listed twice, or once where a rule ignores it), and a tracked file replaced by a directory",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-deleted-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    for (const name of ["c.txt", "d.txt", "e.txt", "f.txt", "g.txt", "h.txt"]) {
      writeFileSync(join(tree, name), `${name}\n`);
    }
    writeFileSync(join(tree, ".gitignore"), "g.txt\n");
    git(tree, home, ["add", "-f", "."]);
    git(tree, home, ["commit", "-q", "-m", "six"], "2026-01-02T10:00:00Z");

    rmSync(join(tree, "c.txt"));
    git(tree, home, ["rm", "-q", "--cached", "d.txt"]);
    git(tree, home, ["rm", "-q", "e.txt"]);
    writeFileSync(join(tree, "f.txt"), "changed\n");
    git(tree, home, ["add", "f.txt"]);
    rmSync(join(tree, "f.txt"));
    git(tree, home, ["rm", "-q", "--cached", "g.txt"]);
    rmSync(join(tree, "h.txt"));
    mkdirSync(join(tree, "h.txt"));
    writeFileSync(join(tree, "h.txt", "child.txt"), "hi\n");
    expect(await same(tree, home)).toEqual([
      " D c.txt",
      "D  d.txt",
      "D  e.txt",
      "MD f.txt",
      "D  g.txt",
      " D h.txt",
      "?? d.txt",
    ]);
  },
  REPOSITORY_CAP,
);

test(
  "the index flags read as git reads them: an intent-to-add entry as added in the tree and as removed once its file is gone, an assume-unchanged or skip-worktree entry as unchanged whatever the tree holds",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-flags-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    writeFileSync(join(tree, "b.txt"), "b\n");
    git(tree, home, ["add", "b.txt"]);
    git(tree, home, ["commit", "-q", "-m", "b"], "2026-01-02T10:00:00Z");

    writeFileSync(join(tree, "promised.txt"), "later\n");
    git(tree, home, ["add", "-N", "promised.txt"]);
    writeFileSync(join(tree, "notes.txt"), "edited\n");
    git(tree, home, ["update-index", "--assume-unchanged", "notes.txt"]);
    rmSync(join(tree, "b.txt"));
    git(tree, home, ["update-index", "--skip-worktree", "b.txt"]);
    expect(await same(tree, home)).toEqual([" A promised.txt"]);

    rmSync(join(tree, "promised.txt"));
    expect(await same(tree, home)).toEqual([" D promised.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "a path is quoted as git quotes it: a space, a quote, a tab, a byte past ASCII under core.quotePath and as itself without it; a backslash in a name is refused",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-quote-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    for (const name of [
      "sp ace.txt",
      'quo"te.txt',
      "ta\tb.txt",
      "r\u00e9sum\u00e9.txt",
      "plain.txt",
    ]) {
      writeFileSync(join(tree, name), "x\n");
    }
    expect(await same(tree, home)).toContain('?? "r\\303\\251sum\\303\\251.txt"');

    git(tree, home, ["config", "core.quotePath", "false"]);
    expect(await same(tree, home)).toContain("?? r\u00e9sum\u00e9.txt");

    writeFileSync(join(tree, "back\\slash.txt"), "x\n");
    expect(gitShort(tree, home)).toContain('?? "back\\\\slash.txt"');
    expect(await refusal(tree, home)).toMatch(/cannot reach as named|carries a backslash/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the ignore files speak at each precedence under git's letter case: a .gitignore at the top and below",
    "with a negation, info/exclude (the main checkout's under a linked worktree), a directory of ignored",
    "files alone, and the excludes file at its default place, where core.excludesFile names it under the",
    "home or relative to the tree; a directory named as the excludes file leaves the status unavailable",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-ignore-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    writeFileSync(join(tree, ".gitignore"), "*.log\n!important.log\n");
    writeFileSync(join(tree, "x.log"), "l\n");
    writeFileSync(join(tree, "X.LOG"), "l\n");
    writeFileSync(join(tree, "important.log"), "l\n");
    mkdirSync(join(tree, "only-ignored"));
    writeFileSync(join(tree, "only-ignored", "y.log"), "l\n");
    mkdirSync(join(tree, "deeper"));
    writeFileSync(join(tree, "deeper", ".gitignore"), "secret\n!*.log\n");
    writeFileSync(join(tree, "deeper", "secret"), "s\n");
    writeFileSync(join(tree, "deeper", "shown"), "s\n");
    writeFileSync(join(tree, "deeper", "unignored.log"), "s\n");
    writeFileSync(join(tree, ".git", "info", "exclude"), "excluded.txt\n");
    writeFileSync(join(tree, "excluded.txt"), "e\n");
    writeFileSync(join(tree, "globally.tmp"), "g\n");
    writeFileSync(join(tree, "keep.tmp"), "k\n");
    expect(await same(tree, home)).toContain("?? X.LOG");

    git(tree, home, ["config", "core.ignoreCase", "true"]);
    expect(await same(tree, home)).not.toContain("?? X.LOG");
    git(tree, home, ["config", "--unset", "core.ignoreCase"]);

    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".config", "git", "ignore"), "# global\n*.tmp\n!keep.tmp\n");
    const global = await same(tree, home);
    expect(global).not.toContain("?? globally.tmp");
    expect(global).toContain("?? keep.tmp");

    writeFileSync(join(home, "my-excludes"), "*.bak\n");
    writeFileSync(join(home, ".gitconfig"), "[core]\n\texcludesFile = ~/my-excludes\n");
    writeFileSync(join(tree, "old.bak"), "b\n");
    const named = await same(tree, home);
    expect(named).toContain("?? globally.tmp");
    expect(named).not.toContain("?? old.bak");

    writeFileSync(join(tree, ".git", "private"), "*.bak\n");
    writeFileSync(join(home, ".gitconfig"), "[core]\n\texcludesFile = .git/private\n");
    expect(await same(tree, home)).not.toContain("?? old.bak");

    writeFileSync(join(home, ".gitconfig"), "[core]\n\texcludesFile = ~/.config\n");
    expect(() => gitShort(tree, home)).toThrow();
    expect((await read(tree, home)).kind).toBe("unavailable");
    rmSync(join(home, ".gitconfig"));

    const linked = join(home, "linked");
    git(tree, home, ["worktree", "add", "-q", linked]);
    writeFileSync(join(linked, "excluded.txt"), "e\n");
    writeFileSync(join(linked, "shown.txt"), "s\n");
    expect(await same(linked, home)).toEqual(["?? shown.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "the executable bit reads as git reads it: the owner's bit alone, a work tree change, a staged change, both, the staged one kept with core.fileMode off; a type change staged or in the tree is refused",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-mode-"));
    const tree = committedRepository(scratch.path);
    const home = scratch.path;
    writeFileSync(join(tree, "run.sh"), "echo\n");
    writeFileSync(join(tree, "stage.sh"), "echo\n");
    writeFileSync(join(tree, "group.sh"), "echo\n");
    git(tree, home, ["add", "run.sh", "stage.sh", "group.sh"]);
    git(tree, home, ["commit", "-q", "-m", "scripts"], "2026-01-02T10:00:00Z");
    chmodSync(join(tree, "run.sh"), 0o755);
    chmodSync(join(tree, "group.sh"), 0o654);
    git(tree, home, ["update-index", "--chmod=+x", "stage.sh"]);
    chmodSync(join(tree, "notes.txt"), 0o755);
    writeFileSync(join(tree, "notes.txt"), "probe notes\nmore\n");
    expect(await same(tree, home)).toEqual([" M notes.txt", " M run.sh", "MM stage.sh"]);

    git(tree, home, ["config", "core.fileMode", "false"]);
    expect(await same(tree, home)).toEqual([" M notes.txt", "M  stage.sh"]);
    git(tree, home, ["config", "core.fileMode", "true"]);

    rmSync(join(tree, "run.sh"));
    symlinkSync("notes.txt", join(tree, "run.sh"));
    expect(gitShort(tree, home)).toContain(" T run.sh");
    expect(await refusal(tree, home)).toMatch(/changed type/);
    git(tree, home, ["add", "run.sh"]);
    expect(gitShort(tree, home)).toContain("T  run.sh");
    expect(await refusal(tree, home)).toMatch(/changed type/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the states the matrix cannot tell are refused by name, each differing from the matrix's own reading:",
    "an unmerged path, an inexact staged rename, a copy candidate under copies (a lone addition passes),",
    "a filter no local driver names, a work tree encoding, an end-of-line rule over a file with a",
    "carriage return (an ignored attributes file included), a submodule holding files and no repository,",
    "an upstream under status.branch; an exact rename reads as git prints it",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-refused-"));
    const home = scratch.path;

    const merged = committedRepository(home, "merged");
    git(merged, home, ["checkout", "-q", "-b", "other"]);
    writeFileSync(join(merged, "notes.txt"), "theirs\n");
    git(merged, home, ["commit", "-q", "-am", "theirs"], "2026-01-02T10:00:00Z");
    git(merged, home, ["checkout", "-q", "main"]);
    writeFileSync(join(merged, "notes.txt"), "ours\n");
    git(merged, home, ["commit", "-q", "-am", "ours"], "2026-01-02T10:00:00Z");
    expect(() => git(merged, home, ["merge", "other"])).toThrow();
    expect(gitShort(merged, home)).toEqual(["UU notes.txt"]);
    expect(await refusal(merged, home)).toMatch(/unmerged/);

    const renamed = committedRepository(home, "renamed");
    git(renamed, home, ["mv", "notes.txt", "moved.txt"]);
    expect(await same(renamed, home)).toEqual(["R  notes.txt -> moved.txt"]);
    writeFileSync(join(renamed, "moved.txt"), "probe notes\nmore\n");
    expect(await same(renamed, home)).toEqual(["RM notes.txt -> moved.txt"]);
    git(renamed, home, ["add", "moved.txt"]);
    expect(gitShort(renamed, home)).toEqual(["R  notes.txt -> moved.txt"]);
    expect(await refusal(renamed, home)).toMatch(/rename/);
    git(renamed, home, ["config", "status.renames", "false"]);
    expect(await same(renamed, home)).toEqual(["A  moved.txt", "D  notes.txt"]);

    const copied = committedRepository(home, "copied");
    writeFileSync(join(copied, "lone.txt"), "lone\n");
    git(copied, home, ["add", "lone.txt"]);
    git(copied, home, ["config", "status.renames", "copies"]);
    expect(await same(copied, home)).toEqual(["A  lone.txt"]);
    writeFileSync(join(copied, "notes.txt"), "probe notes\nmore\n");
    writeFileSync(join(copied, "twin.txt"), "probe notes\nmore\n");
    git(copied, home, ["add", "notes.txt", "twin.txt"]);
    expect(gitShort(copied, home)).toContain("C  notes.txt -> twin.txt");
    expect(await refusal(copied, home)).toMatch(/copy/);

    const filtered = committedRepository(home, "filtered");
    writeFileSync(join(filtered, ".gitattributes"), "*.txt filter=elsewhere\n");
    expect(await refusal(filtered, home)).toMatch(/names elsewhere/);
    writeFileSync(join(filtered, ".gitattributes"), "*.txt filter=local\n");
    git(filtered, home, ["config", "filter.local.clean", "/bin/cat"]);
    await same(filtered, home);
    writeFileSync(join(filtered, ".gitattributes"), "*.txt working-tree-encoding=UTF-16\n");
    expect(await refusal(filtered, home)).toMatch(/working-tree-encoding/);

    // git listed this file as modified too, so the refusal is the conservative reading of a rule that can hide a change.
    const crlf = committedRepository(home, "crlf");
    writeFileSync(join(crlf, ".gitattributes"), "* text=auto\n");
    writeFileSync(join(crlf, "notes.txt"), "probe notes\r\n");
    expect(await refusal(crlf, home)).toMatch(/end-of-line or ident rule/);
    writeFileSync(join(crlf, ".git", "info", "exclude"), ".gitattributes\n");
    expect(await refusal(crlf, home)).toMatch(/end-of-line or ident rule/);
    writeFileSync(join(crlf, "notes.txt"), "probe notes\nmore\n");
    await same(crlf, home);

    const parent = committedRepository(home, "parent");
    mkdirSync(join(parent, "child"));
    writeFileSync(join(parent, "child", "f.txt"), "f\n");
    git(parent, home, ["update-index", "--add", "--cacheinfo", `160000,${"0".repeat(39)}1,child`]);
    expect(await refusal(parent, home)).toMatch(/holding files and no repository/);

    const tracked = committedRepository(home, "tracked");
    git(tracked, home, ["config", "status.branch", "true"]);
    expect(await same(tracked, home)).toEqual(["## main"]);
    git(tracked, home, ["remote", "add", "origin", join(home, "origin.git")]);
    git(tracked, home, ["config", "branch.main.remote", "origin"]);
    git(tracked, home, ["config", "branch.main.merge", "refs/heads/main"]);
    expect(await refusal(tracked, home)).toMatch(/ahead and behind/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "a submodule reads as git reads it under --ignore-submodules=dirty: staged as added, its commit",
    "staged as modified, its HEAD moved in the tree, its directory gone (unless assume-unchanged or",
    "skip-worktree keeps git from it), not checked out, dropped from the index; an untracked file",
    "beside it lists on its own",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-submodule-"));
    const home = scratch.path;
    const child = committedRepository(home, "child");
    const parent = committedRepository(home, "parent");
    const childHead = git(child, home, ["rev-parse", "HEAD"]);
    mkdirSync(join(parent, "pkgs"));
    cpSync(child, join(parent, "pkgs", "child"), { recursive: true });
    git(parent, home, ["update-index", "--add", "--cacheinfo", `160000,${childHead},pkgs/child`]);
    expect(await same(parent, home)).toEqual(["A  pkgs/child"]);
    git(parent, home, ["commit", "-q", "-m", "add child"], "2026-01-02T10:00:00Z");
    writeFileSync(join(parent, "pkgs", "child", "notes.txt"), "dirty\n");
    writeFileSync(join(parent, "pkgs", "new.txt"), "n\n");
    expect(await same(parent, home)).toEqual(["?? pkgs/new.txt"]);
    rmSync(join(parent, "pkgs", "new.txt"));

    git(
      join(parent, "pkgs", "child"),
      home,
      ["commit", "-q", "-am", "moved"],
      "2026-01-03T10:00:00Z",
    );
    expect(await same(parent, home)).toEqual([" M pkgs/child"]);
    const moved = git(join(parent, "pkgs", "child"), home, ["rev-parse", "HEAD"]);
    git(parent, home, ["update-index", "--cacheinfo", `160000,${moved},pkgs/child`]);
    expect(await same(parent, home)).toEqual(["M  pkgs/child"]);
    git(parent, home, ["update-index", "--cacheinfo", `160000,${childHead},pkgs/child`]);

    rmSync(join(parent, "pkgs", "child"), { recursive: true });
    expect(await same(parent, home)).toEqual([" D pkgs/child"]);
    git(parent, home, ["update-index", "--skip-worktree", "pkgs/child"]);
    expect(await same(parent, home)).toEqual([]);
    git(parent, home, ["update-index", "--no-skip-worktree", "pkgs/child"]);
    git(parent, home, ["update-index", "--assume-unchanged", "pkgs/child"]);
    expect(await same(parent, home)).toEqual([]);
    git(parent, home, ["update-index", "--no-assume-unchanged", "pkgs/child"]);
    expect(await same(parent, home)).toEqual([" D pkgs/child"]);
    mkdirSync(join(parent, "pkgs", "child"));
    expect(await same(parent, home)).toEqual([]);

    git(parent, home, ["rm", "-q", "--cached", "pkgs/child"]);
    expect(await same(parent, home)).toEqual(["D  pkgs/child"]);
  },
  REPOSITORY_CAP,
);

test(
  "the settings reshape the listing as git's do: every file under showUntrackedFiles=all, none under no, unavailable under a word git refuses, the headers of an unborn and a detached branch, and a linked worktree reads as its checkout",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-settings-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    mkdirSync(join(tree, "loose"));
    writeFileSync(join(tree, "loose", "a.txt"), "a\n");
    writeFileSync(join(tree, "loose", "b.txt"), "b\n");
    git(tree, home, ["config", "status.showUntrackedFiles", "all"]);
    expect(await same(tree, home)).toEqual(["?? loose/a.txt", "?? loose/b.txt"]);
    git(tree, home, ["config", "status.showUntrackedFiles", "no"]);
    expect(await same(tree, home)).toEqual([]);
    git(tree, home, ["config", "status.showUntrackedFiles", "bogus"]);
    expect(() => gitShort(tree, home)).toThrow();
    expect((await read(tree, home)).kind).toBe("unavailable");
    git(tree, home, ["config", "--unset", "status.showUntrackedFiles"]);

    git(tree, home, ["config", "status.branch", "true"]);
    git(tree, home, ["checkout", "-q", "--detach"]);
    expect(await same(tree, home)).toEqual(["## HEAD (no branch)", "?? loose/"]);
    const unborn = join(home, "unborn");
    mkdirSync(unborn);
    git(unborn, home, ["init", "-q", "-b", "main"]);
    git(unborn, home, ["config", "status.branch", "true"]);
    writeFileSync(join(unborn, "a.txt"), "a\n");
    expect(await same(unborn, home)).toEqual(["## No commits yet on main", "?? a.txt"]);

    git(tree, home, ["checkout", "-q", "main"]);
    git(tree, home, ["config", "--unset", "status.branch"]);
    const linked = join(home, "linked");
    git(tree, home, ["worktree", "add", "-q", linked]);
    writeFileSync(join(linked, "notes.txt"), "changed in the worktree\n");
    writeFileSync(join(linked, "extra.txt"), "x\n");
    expect(await same(linked, home)).toEqual([" M notes.txt", "?? extra.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the ignore rules read through the ignore library as git reads them: a negated bracket class, a named",
    "class, and a `?` against a multi-byte character compose as git's lines, a plain bracket class too, a",
    "negation in a deeper file over the exclude file, a directory",
    "excluded over a deeper re-inclusion under a tracked directory, a linked .gitignore unread; a `.git`",
    "entry is passed over at any depth, one that is no repository by git's check walks as a directory;",
    "the index folds under core.ignoreCase",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-matcher-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    // The forms tests/git/exclude.test.ts holds against git compose; a `?` counts a multi-byte character's bytes
    // as git does, so `?.txt` leaves a two-byte name listed.
    writeFileSync(join(tree, ".gitignore"), "[!a]*\n");
    for (const name of ["a", "b", "c", "1.tmp"]) writeFileSync(join(tree, name), "x\n");
    expect(await same(tree, home)).toEqual(["?? a"]);
    writeFileSync(join(tree, ".gitignore"), "[[:digit:]]*.tmp\n");
    expect(await same(tree, home)).toEqual(["?? .gitignore", "?? a", "?? b", "?? c"]);
    writeFileSync(join(tree, ".gitignore"), "?.txt\n*.py[cod]\n");
    for (const name of ["a.txt", "a.py", "a.pyc", "a.pyo"]) writeFileSync(join(tree, name), "x\n");
    expect(await same(tree, home)).toEqual([
      "?? .gitignore",
      "?? 1.tmp",
      "?? a",
      "?? a.py",
      "?? b",
      "?? c",
    ]);
    writeFileSync(join(tree, "\u00e9.txt"), "x\n");
    expect(await same(tree, home)).toContain('?? "\\303\\251.txt"');
    for (const name of ["a", "b", "c", "1.tmp", "a.txt", "a.py", "a.pyc", "a.pyo", "\u00e9.txt"])
      rmSync(join(tree, name));

    mkdirSync(join(tree, "sub"));
    writeFileSync(join(tree, "sub", "x"), "x\n");
    writeFileSync(join(tree, ".git", "info", "exclude"), "sub/\n");
    writeFileSync(join(tree, ".gitignore"), "!sub/\n");
    expect(await same(tree, home)).toEqual(["?? .gitignore", "?? sub/"]);

    mkdirSync(join(tree, "inc"));
    writeFileSync(join(tree, "inc", "file"), "f\n");
    git(tree, home, ["add", "inc/file"]);
    writeFileSync(join(tree, ".gitignore"), "inc/\nsub/\n");
    writeFileSync(join(tree, "inc", ".gitignore"), "!extra\n");
    writeFileSync(join(tree, "inc", "extra"), "e\n");
    expect(await same(tree, home)).toEqual(["A  inc/file", "?? .gitignore"]);

    const linked = committedRepository(home, "linked");
    writeFileSync(join(linked, "rules"), "x\n");
    symlinkSync("rules", join(linked, ".gitignore"));
    writeFileSync(join(linked, "x"), "x\n");
    expect(await same(linked, home)).toEqual(["?? .gitignore", "?? rules", "?? x"]);

    const entries = committedRepository(home, "entries");
    mkdirSync(join(entries, "sub", ".git"), { recursive: true });
    writeFileSync(join(entries, "sub", "b"), "b\n");
    expect(await same(entries, home)).toEqual(["?? sub/"]);
    git(entries, home, ["config", "status.showUntrackedFiles", "all"]);
    expect(await same(entries, home)).toEqual(["?? sub/b"]);
    rmSync(join(entries, "sub", ".git"), { recursive: true });
    writeFileSync(join(entries, "sub", ".git"), "garbage\n");
    expect(await same(entries, home)).toEqual(["?? sub/b"]);
    writeFileSync(join(entries, "sub", ".git"), "gitdir: /nonexistent\n");
    expect(await same(entries, home)).toEqual(["?? sub/b"]);
    writeFileSync(join(entries, "sub", ".git"), "gitdir: ../.git\n");
    expect(await same(entries, home)).toEqual(["?? sub/"]);
    rmSync(join(entries, "sub", ".git"));
    git(join(entries, "sub"), home, ["init", "-q"]);
    expect(await same(entries, home)).toEqual(["?? sub/"]);

    const folded = committedRepository(home, "folded");
    git(folded, home, ["config", "core.ignoreCase", "true"]);
    renameSync(join(folded, "notes.txt"), join(folded, "NOTES.TXT"));
    expect(await same(folded, home)).toEqual([" D notes.txt"]);
    cpSync(join(folded, "NOTES.TXT"), join(folded, "notes.txt"));
    expect(await same(folded, home)).toEqual([]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "renames pair as git pairs them in either column: an intent-to-add file of a deleted file's content",
    "in the work tree, a staged change of the source kept beside it; a link added for a regular file's",
    "content is no rename, a link moved is one (the first of two of its content in byte order); an",
    "inexact work tree rename is refused; a tracked directory turned file reads as removals and an",
    "untracked file",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-renames-"));
    const home = scratch.path;
    const moved = committedRepository(home, "moved");
    renameSync(join(moved, "notes.txt"), join(moved, "moved.txt"));
    git(moved, home, ["add", "-N", "moved.txt"]);
    expect(await same(moved, home)).toEqual([" R notes.txt -> moved.txt"]);

    const staged = committedRepository(home, "staged");
    writeFileSync(join(staged, "notes.txt"), "staged\n");
    git(staged, home, ["add", "notes.txt"]);
    renameSync(join(staged, "notes.txt"), join(staged, "moved.txt"));
    git(staged, home, ["add", "-N", "moved.txt"]);
    expect(await same(staged, home)).toContain(" R notes.txt -> moved.txt");

    const inexact = committedRepository(home, "inexact");
    renameSync(join(inexact, "notes.txt"), join(inexact, "other.txt"));
    appendFileSync(join(inexact, "other.txt"), "more\n");
    git(inexact, home, ["add", "-N", "other.txt"]);
    expect(await refusal(inexact, home)).toMatch(/rename/);

    const linked = committedRepository(home, "linked");
    writeFileSync(join(linked, "word.txt"), "target");
    symlinkSync("target", join(linked, "old"));
    git(linked, home, ["add", "word.txt", "old"]);
    git(linked, home, ["commit", "-q", "-m", "word and link"], "2026-01-02T10:00:00Z");
    git(linked, home, ["rm", "-q", "word.txt"]);
    symlinkSync("target", join(linked, "new"));
    git(linked, home, ["add", "new"]);
    expect(await same(linked, home)).toEqual(["A  new", "D  word.txt"]);
    // Two links of the moved one's content: the first in byte order takes it, as git's exact pass does.
    git(linked, home, ["mv", "old", "newer"]);
    expect(await same(linked, home)).toEqual(["R  old -> new", "A  newer", "D  word.txt"]);

    const turned = committedRepository(home, "turned");
    mkdirSync(join(turned, "sub"));
    writeFileSync(join(turned, "sub", "a"), "a\n");
    git(turned, home, ["add", "sub/a"]);
    git(turned, home, ["commit", "-q", "-m", "sub"], "2026-01-02T10:00:00Z");
    rmSync(join(turned, "sub"), { recursive: true });
    writeFileSync(join(turned, "sub"), "f\n");
    expect(await same(turned, home)).toEqual([" D sub/a", "?? sub"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the spellings git reads: status.showUntrackedFiles as a boolean word, a bare name, or its three",
    "modes; the branch header through HEAD's symbolic chain and a symlink HEAD; core.autocrlf on refused",
    "(git converts by attributes), a value git reads as no boolean refused by name (every command fails)",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-spellings-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    mkdirSync(join(tree, "new"));
    writeFileSync(join(tree, "new", "file"), "x\n");
    writeFileSync(join(tree, "notes.txt"), "changed\n");
    for (const value of ["true", "yes", "1", "false", "0", "", "normal", "all", "no"]) {
      git(tree, home, ["config", "status.showUntrackedFiles", value]);
      expect([value, await same(tree, home)]).toEqual([value, gitShort(tree, home)]);
    }
    expect(await same(tree, home)).toEqual([" M notes.txt"]);
    git(tree, home, ["config", "--unset", "status.showUntrackedFiles"]);
    appendFileSync(join(tree, ".git", "config"), "[status]\n\tshowUntrackedFiles\n");
    expect(await same(tree, home)).toEqual([" M notes.txt", "?? new/"]);
    writeFileSync(
      join(tree, ".git", "config"),
      readFileSync(join(tree, ".git", "config"), "utf8").replace(
        "[status]\n\tshowUntrackedFiles\n",
        "",
      ),
    );

    git(tree, home, ["config", "status.branch", "true"]);
    git(tree, home, ["symbolic-ref", "refs/heads/alias", "refs/heads/main"]);
    git(tree, home, ["symbolic-ref", "HEAD", "refs/heads/alias"]);
    expect(await same(tree, home)).toEqual(["## main", " M notes.txt", "?? new/"]);
    rmSync(join(tree, ".git", "HEAD"));
    symlinkSync("refs/heads/main", join(tree, ".git", "HEAD"));
    expect(await same(tree, home)).toEqual(["## main", " M notes.txt", "?? new/"]);
    rmSync(join(tree, ".git", "HEAD"));
    writeFileSync(join(tree, ".git", "HEAD"), "ref: refs/heads/main\n");
    git(tree, home, ["config", "--unset", "status.branch"]);

    git(tree, home, ["config", "core.autocrlf", "true"]);
    writeFileSync(join(tree, ".gitattributes"), "notes.txt -text\n");
    writeFileSync(join(tree, "notes.txt"), "probe notes\r\n");
    expect(gitShort(tree, home)).toContain(" M notes.txt");
    expect(await refusal(tree, home)).toMatch(/core\.autocrlf/);
    git(tree, home, ["config", "core.autocrlf", "input"]);
    expect(await refusal(tree, home)).toMatch(/core\.autocrlf/);
    // A value git reads as no boolean fails every command, the branch and the log included: refused by name.
    git(tree, home, ["config", "core.autocrlf", "sometimes"]);
    expect(() => gitShort(tree, home)).toThrow();
    expect(await refusal(tree, home)).toMatch(/core\.autocrlf/);
    git(tree, home, ["config", "core.autocrlf", "false"]);
    expect(await same(tree, home)).toEqual([" M notes.txt", "?? .gitattributes", "?? new/"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the walk follows dir.c where the tree is odd: a .gitignore opening with a byte order mark, one gone",
    "from the tree under skip-worktree read from the index, a `.Git` entry passed over under",
    "core.ignoreCase, a pipe passed over, a tracked file turned directory listing its files under `all`",
    "alone, a `.git` link that dangles, names the repository's own git directory, or a gitfile naming a",
    "regular file walked as a directory, a link to another repository's git directory not",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-odd-"));
    const home = scratch.path;
    const marked = committedRepository(home, "marked");
    writeFileSync(join(marked, ".gitignore"), "\uFEFF*.log\n");
    writeFileSync(join(marked, "a.log"), "l\n");
    expect(await same(marked, home)).toEqual(["?? .gitignore"]);

    const skipped = committedRepository(home, "skipped");
    writeFileSync(join(skipped, ".gitignore"), "*.log\n");
    git(skipped, home, ["add", ".gitignore"]);
    git(skipped, home, ["commit", "-q", "-m", "ignore"], "2026-01-02T10:00:00Z");
    git(skipped, home, ["update-index", "--skip-worktree", ".gitignore"]);
    rmSync(join(skipped, ".gitignore"));
    writeFileSync(join(skipped, "a.log"), "l\n");
    expect(await same(skipped, home)).toEqual([]);
    git(skipped, home, ["update-index", "--no-skip-worktree", ".gitignore"]);
    expect(await same(skipped, home)).toEqual([" D .gitignore", "?? a.log"]);

    const cased = committedRepository(home, "cased");
    execFileSync("mkfifo", [join(cased, "pipe")]);
    expect(await same(cased, home)).toEqual([]);
    git(cased, home, ["config", "core.ignoreCase", "true"]);
    writeFileSync(join(cased, ".Git"), "x\n");
    expect(await same(cased, home)).toEqual([]);
    rmSync(join(cased, ".Git"));
    mkdirSync(join(cased, ".Git"));
    writeFileSync(join(cased, ".Git", "y"), "y\n");
    expect(await same(cased, home)).toEqual([]);
    git(cased, home, ["config", "core.ignoreCase", "false"]);
    expect(await same(cased, home)).toEqual(["?? .Git/"]);

    const turned = committedRepository(home, "turned");
    rmSync(join(turned, "notes.txt"));
    mkdirSync(join(turned, "notes.txt"));
    writeFileSync(join(turned, "notes.txt", "u"), "u\n");
    expect(await same(turned, home)).toEqual([" D notes.txt"]);
    git(turned, home, ["config", "status.showUntrackedFiles", "all"]);
    expect(await same(turned, home)).toEqual([" D notes.txt", "?? notes.txt/u"]);

    const linked = committedRepository(home, "linked");
    git(linked, home, ["config", "status.showUntrackedFiles", "all"]);
    mkdirSync(join(linked, "sub"));
    writeFileSync(join(linked, "sub", "u"), "u\n");
    symlinkSync("/nonexistent", join(linked, "sub", ".git"));
    expect(await same(linked, home)).toEqual(["?? sub/u"]);
    rmSync(join(linked, "sub", ".git"));
    symlinkSync("../.git", join(linked, "sub", ".git"));
    expect(await same(linked, home)).toEqual(["?? sub/u"]);
    rmSync(join(linked, "sub", ".git"));
    writeFileSync(join(linked, "sub", ".git"), "gitdir: ../notes.txt\n");
    expect(await same(linked, home)).toEqual(["?? sub/u"]);
    rmSync(join(linked, "sub", ".git"));
    const other = join(home, "other.git");
    git(home, home, ["init", "-q", "--bare", other]);
    symlinkSync(other, join(linked, "sub", ".git"));
    expect(await same(linked, home)).toEqual(["?? sub/"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the columns follow diff-lib and diffcore-rename where they interact: an intent-to-add entry over a",
    "path HEAD holds reads as deleted and added, a work tree rename after a staged one keeps the staged",
    "rename's source, more identical deleted paths than git's exact pass weighs refuse; the attributes",
    "git reads from the index where the tree lacks the file, and a `#` inside a pattern, each reach the",
    "normalization refusal",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-columns-"));
    const home = scratch.path;
    const promised = committedRepository(home, "promised");
    git(promised, home, ["rm", "-q", "--cached", "notes.txt"]);
    git(promised, home, ["add", "-N", "notes.txt"]);
    expect(await same(promised, home)).toEqual(["DA notes.txt"]);

    const twice = committedRepository(home, "twice");
    git(twice, home, ["mv", "notes.txt", "g.txt"]);
    renameSync(join(twice, "g.txt"), join(twice, "h.txt"));
    git(twice, home, ["add", "-N", "h.txt"]);
    expect(await same(twice, home)).toEqual(["R  notes.txt -> g.txt", " R g.txt -> h.txt"]);

    const many = committedRepository(home, "many");
    mkdirSync(join(many, "before"));
    for (let at = 1; at <= 101; at += 1) {
      writeFileSync(join(many, "before", String(at).padStart(3, "0")), "same\n");
    }
    git(many, home, ["add", "before"]);
    git(many, home, ["commit", "-q", "-m", "many"], "2026-01-02T10:00:00Z");
    git(many, home, ["rm", "-q", "-r", "before"]);
    mkdirSync(join(many, "after"));
    writeFileSync(join(many, "after", "101"), "same\n");
    git(many, home, ["add", "after"]);
    expect(gitShort(many, home)).toContain("R  before/001 -> after/101");
    expect(await refusal(many, home)).toMatch(/more deleted paths than git's exact pass weighs/);

    // git reads the attributes from the index where the tree lacks the file, so the CRLF file under `text` is
    // unchanged to git and a normalization case to the reader; without the fallback it would read as modified.
    const indexed = committedRepository(home, "indexed");
    writeFileSync(join(indexed, ".gitattributes"), "crlf.txt text\n");
    writeFileSync(join(indexed, "crlf.txt"), "x\r\ny\r\n");
    git(indexed, home, ["add", ".gitattributes", "crlf.txt"]);
    git(indexed, home, ["commit", "-q", "-m", "attributes"], "2026-01-02T10:00:00Z");
    rmSync(join(indexed, ".gitattributes"));
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(indexed, "crlf.txt"), later, later);
    expect(gitShort(indexed, home)).toEqual([" D .gitattributes"]);
    expect(await refusal(indexed, home)).toMatch(/end-of-line or ident rule/);

    const hashed = committedRepository(home, "hashed");
    writeFileSync(join(hashed, ".gitattributes"), "a#b text\n");
    writeFileSync(join(hashed, "a#b"), "x\r\n");
    git(hashed, home, ["add", ".gitattributes", "a#b"]);
    git(hashed, home, ["commit", "-q", "-m", "hash"], "2026-01-02T10:00:00Z");
    utimesSync(join(hashed, "a#b"), later, later);
    expect(gitShort(hashed, home)).toEqual([]);
    expect(await refusal(hashed, home)).toMatch(/end-of-line or ident rule/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the settings read in git's order: status.renames' last entry over diff.renames' first, every",
    "status.showUntrackedFiles entry read (a boolean with leading whitespace, a word spelled exactly, an",
    "earlier value git refuses), an empty core.excludesFile or core.attributesFile naming no file at all,",
    "core.autocrlf refused where the repository's own file says on whatever the worktree's says and the",
    "other way round",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-order-"));
    const home = scratch.path;
    const renamed = committedRepository(home, "renamed");
    writeFileSync(join(home, ".gitconfig"), "[diff]\n\trenames = false\n");
    git(renamed, home, ["config", "diff.renames", "true"]);
    git(renamed, home, ["mv", "notes.txt", "moved.txt"]);
    expect(await same(renamed, home)).toEqual(["A  moved.txt", "D  notes.txt"]);
    writeFileSync(join(home, ".gitconfig"), "[diff]\n\trenames = true\n");
    git(renamed, home, ["config", "diff.renames", "false"]);
    expect(await same(renamed, home)).toEqual(["R  notes.txt -> moved.txt"]);
    writeFileSync(join(home, ".gitconfig"), "[status]\n\trenames = false\n");
    git(renamed, home, ["config", "status.renames", "true"]);
    expect(await same(renamed, home)).toEqual(["R  notes.txt -> moved.txt"]);
    rmSync(join(home, ".gitconfig"));

    const spelled = committedRepository(home, "spelled");
    writeFileSync(join(spelled, "u"), "u\n");
    for (const [value, expected] of [
      [" 0", []],
      ["No", []],
      ["0x1", ["?? u"]],
    ] as const) {
      git(spelled, home, ["config", "status.showUntrackedFiles", value]);
      expect([value, await same(spelled, home)]).toEqual([value, [...expected]]);
    }
    for (const value of ["2g", " all", "ALL"]) {
      git(spelled, home, ["config", "status.showUntrackedFiles", value]);
      expect(() => gitShort(spelled, home)).toThrow();
      expect([value, (await read(spelled, home)).kind]).toEqual([value, "unavailable"]);
    }
    git(spelled, home, ["config", "status.showUntrackedFiles", "all"]);
    writeFileSync(join(home, ".gitconfig"), "[status]\n\tshowUntrackedFiles = bogus\n");
    expect(() => gitShort(spelled, home)).toThrow();
    expect((await read(spelled, home)).kind).toBe("unavailable");
    rmSync(join(home, ".gitconfig"));
    git(spelled, home, ["config", "--unset", "status.showUntrackedFiles"]);

    mkdirSync(join(home, ".config", "git"), { recursive: true });
    writeFileSync(join(home, ".config", "git", "ignore"), "*\n");
    expect(await same(spelled, home)).toEqual([]);
    git(spelled, home, ["config", "core.excludesFile", ""]);
    expect(await same(spelled, home)).toEqual(["?? u"]);
    git(spelled, home, ["config", "--unset", "core.excludesFile"]);
    rmSync(join(home, ".config", "git", "ignore"));
    git(spelled, home, ["config", "core.attributesFile", ""]);
    expect(await same(spelled, home)).toEqual(["?? u"]);
    git(spelled, home, ["config", "--unset", "core.attributesFile"]);
    mkdirSync(join(spelled, ".gitignore"));
    mkdirSync(join(spelled, ".gitattributes"));
    writeFileSync(join(spelled, "notes.txt"), "changed\n");
    expect(await same(spelled, home)).toEqual([" M notes.txt", "?? u"]);

    const converted = committedRepository(home, "converted");
    git(converted, home, ["config", "extensions.worktreeConfig", "true"]);
    git(converted, home, ["config", "core.autocrlf", "true"]);
    git(converted, home, ["config", "--worktree", "core.autocrlf", "false"]);
    writeFileSync(join(converted, "notes.txt"), "probe notes\r\n");
    expect(gitShort(converted, home)).toEqual([" M notes.txt"]);
    expect(await refusal(converted, home)).toMatch(/core\.autocrlf/);
    git(converted, home, ["config", "core.autocrlf", "false"]);
    git(converted, home, ["config", "--worktree", "core.autocrlf", "true"]);
    expect(await refusal(converted, home)).toMatch(/core\.autocrlf/);
    git(converted, home, ["config", "--worktree", "core.autocrlf", "false"]);
    expect(await same(converted, home)).toEqual([" M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the work tree column follows diff-lib's order: an intent-to-add entry under assume-unchanged or",
    "skip-worktree reads nothing, one whose file is gone or became a directory reads removed; a tracked",
    "file replaced by a checked-out repository reads changed, by an unborn one removed; a skip-worktree",
    "file standing under a sparse checkout is compared (refused under sparse.expectFilesOutsideOfPatterns)",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-worktree-column-"));
    const home = scratch.path;
    const promised = committedRepository(home, "promised");
    writeFileSync(join(promised, "g"), "g\n");
    git(promised, home, ["add", "-N", "g"]);
    git(promised, home, ["update-index", "--assume-unchanged", "g"]);
    expect(await same(promised, home)).toEqual([]);
    git(promised, home, ["update-index", "--no-assume-unchanged", "g"]);
    git(promised, home, ["update-index", "--skip-worktree", "g"]);
    expect(await same(promised, home)).toEqual([]);
    git(promised, home, ["update-index", "--no-skip-worktree", "g"]);
    rmSync(join(promised, "g"));
    expect(await same(promised, home)).toEqual([" D g"]);
    mkdirSync(join(promised, "g"));
    writeFileSync(join(promised, "g", "child"), "c\n");
    expect(await same(promised, home)).toEqual([" D g"]);

    const replaced = committedRepository(home, "replaced");
    const source = committedRepository(home, "source");
    rmSync(join(replaced, "notes.txt"));
    git(home, home, ["clone", "-q", source, join(replaced, "notes.txt")]);
    expect(await same(replaced, home)).toEqual([" M notes.txt"]);
    rmSync(join(replaced, "notes.txt"), { recursive: true });
    mkdirSync(join(replaced, "notes.txt"));
    git(join(replaced, "notes.txt"), home, ["init", "-q"]);
    expect(await same(replaced, home)).toEqual([" D notes.txt"]);

    const sparse = committedRepository(home, "sparse");
    mkdirSync(join(sparse, "d"));
    writeFileSync(join(sparse, "d", "b"), "b\n");
    git(sparse, home, ["add", "d/b"]);
    git(sparse, home, ["commit", "-q", "-m", "d"], "2026-01-02T10:00:00Z");
    git(sparse, home, ["sparse-checkout", "set", "--no-sparse-index", "--cone"]);
    expect(git(sparse, home, ["ls-files", "-t", "d/b"])).toBe("S d/b");
    mkdirSync(join(sparse, "d"));
    writeFileSync(join(sparse, "d", "b"), "changed\n");
    expect(await same(sparse, home)).toEqual([" M d/b"]);
    git(sparse, home, ["update-index", "--skip-worktree", "d/b"]);
    git(sparse, home, ["config", "sparse.expectFilesOutsideOfPatterns", "true"]);
    expect(await refusal(sparse, home)).toMatch(/expectFilesOutsideOfPatterns/);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the walk under odd names and entries: a file named `...` listed as git lists it, and one under a directory,",
    "a name outside UTF-8 refused, a pipe",
    "named `.git` in an untracked directory walked past (git opens no pipe), a skip-worktree .gitignore",
    "replaced by a link read from the index",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-odd-names-"));
    const home = scratch.path;
    const dotted = committedRepository(home, "dotted");
    writeFileSync(join(dotted, "..."), "x\n");
    expect(await same(dotted, home)).toEqual(["?? ..."]);
    git(dotted, home, ["config", "status.showUntrackedFiles", "no"]);
    expect(await same(dotted, home)).toEqual([]);
    git(dotted, home, ["config", "--unset", "status.showUntrackedFiles"]);
    rmSync(join(dotted, "..."));
    mkdirSync(join(dotted, "sub"));
    writeFileSync(join(dotted, "sub", "..."), "x\n");
    expect(await same(dotted, home)).toEqual(["?? sub/"]);

    const bytes = committedRepository(home, "bytes");
    writeFileSync(Buffer.concat([Buffer.from(`${bytes}/bad`, "utf8"), Buffer.from([0xff])]), "x\n");
    expect(gitShort(bytes, home)).toEqual(['?? "bad\\377"']);
    expect(await refusal(bytes, home)).toMatch(/outside UTF-8/);

    const piped = committedRepository(home, "piped");
    git(piped, home, ["config", "status.showUntrackedFiles", "all"]);
    mkdirSync(join(piped, "sub"));
    writeFileSync(join(piped, "sub", "x"), "x\n");
    execFileSync("mkfifo", [join(piped, "sub", ".git")]);
    expect(await same(piped, home)).toEqual(["?? sub/x"]);

    const relinked = committedRepository(home, "relinked");
    writeFileSync(join(relinked, ".gitignore"), "*.tmp\n");
    git(relinked, home, ["add", ".gitignore"]);
    git(relinked, home, ["commit", "-q", "-m", "ignore"], "2026-01-02T10:00:00Z");
    git(relinked, home, ["update-index", "--skip-worktree", ".gitignore"]);
    rmSync(join(relinked, ".gitignore"));
    symlinkSync("notes.txt", join(relinked, ".gitignore"));
    writeFileSync(join(relinked, "a.tmp"), "t\n");
    expect(await same(relinked, home)).toEqual([]);
  },
  REPOSITORY_CAP,
);

test(
  "a tracked file replaced by a pipe reads changed and an intent-to-add one added, the pipe never read",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-pipe-entry-"));
    const home = scratch.path;
    const piped = committedRepository(home, "piped");
    rmSync(join(piped, "notes.txt"));
    execFileSync("mkfifo", [join(piped, "notes.txt")]);
    expect(await same(piped, home)).toEqual([" M notes.txt"]);
    writeFileSync(join(piped, "b"), "b\n");
    git(piped, home, ["add", "-N", "b"]);
    rmSync(join(piped, "b"));
    execFileSync("mkfifo", [join(piped, "b")]);
    expect(await same(piped, home)).toEqual([" A b", " M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "`crlf=input` is a normalizing attribute, so a CRLF file under it reaches the normalization refusal",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-crlf-input-"));
    const home = scratch.path;
    const input = committedRepository(home, "input");
    writeFileSync(join(input, ".gitattributes"), "a crlf=input\n");
    writeFileSync(join(input, "a"), "x\r\ny\r\n");
    git(input, home, ["add", ".gitattributes", "a"]);
    git(input, home, ["commit", "-q", "-m", "input"], "2026-01-02T10:00:00Z");
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(input, "a"), later, later);
    expect(gitShort(input, home)).toEqual([]);
    expect(await refusal(input, home)).toMatch(/end-of-line or ident rule/);
  },
  REPOSITORY_CAP,
);

test(
  "a present skip-worktree submodule under a sparse checkout is compared, as git clears the bit",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-sparse-gitlink-"));
    const home = scratch.path;
    const sparse = committedRepository(home, "sparse");
    const child = committedRepository(home, "child");
    const childHead = git(child, home, ["rev-parse", "HEAD"]);
    cpSync(child, join(sparse, "child"), { recursive: true });
    git(sparse, home, ["update-index", "--add", "--cacheinfo", `160000,${childHead},child`]);
    git(sparse, home, ["commit", "-q", "-m", "child"], "2026-01-02T10:00:00Z");
    git(sparse, home, ["update-index", "--skip-worktree", "child"]);
    git(sparse, home, ["config", "core.sparseCheckout", "true"]);
    git(
      join(sparse, "child"),
      home,
      ["commit", "-q", "--allow-empty", "-m", "advance"],
      "2026-01-03T10:00:00Z",
    );
    expect(await same(sparse, home)).toEqual([" M child"]);
  },
  REPOSITORY_CAP,
);

test(
  "a repository of its own standing at a tracked file's path lists nothing under showUntrackedFiles=all",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-nested-at-file-"));
    const home = scratch.path;
    const child = committedRepository(home, "child");
    const nested = committedRepository(home, "nested");
    git(nested, home, ["config", "status.showUntrackedFiles", "all"]);
    rmSync(join(nested, "notes.txt"));
    git(home, home, ["clone", "-q", child, join(nested, "notes.txt")]);
    expect(await same(nested, home)).toEqual([" M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "a directory of another letter case over a tracked file lists under core.ignoreCase (an exact check)",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-case-directory-"));
    const home = scratch.path;
    const cased = committedRepository(home, "cased");
    git(cased, home, ["config", "core.ignoreCase", "true"]);
    rmSync(join(cased, "notes.txt"));
    mkdirSync(join(cased, "NOTES.TXT"));
    writeFileSync(join(cased, "NOTES.TXT", "u"), "u\n");
    expect(await same(cased, home)).toEqual([" D notes.txt", "?? NOTES.TXT/"]);
  },
  REPOSITORY_CAP,
);

test(
  "a tracked name outside UTF-8 refuses by name once deleted, as git prints its bytes",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-tracked-bytes-"));
    const home = scratch.path;
    const bytes = committedRepository(home, "bytes");
    const badName = Buffer.concat([Buffer.from(`${bytes}/bad`, "utf8"), Buffer.from([0xff])]);
    writeFileSync(badName, "x\n");
    git(bytes, home, ["add", "-A"]);
    git(bytes, home, ["commit", "-q", "-m", "bytes"], "2026-01-02T10:00:00Z");
    rmSync(badName);
    expect(gitShort(bytes, home)).toEqual([' D "bad\\377"']);
    expect(await refusal(bytes, home)).toMatch(/outside UTF-8/);
  },
  REPOSITORY_CAP,
);

test(
  "a shared clone (an alternate object store) refuses by name before any object is read",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-shared-clone-"));
    const home = scratch.path;
    const child = committedRepository(home, "child");
    const shared = join(home, "shared");
    git(home, home, ["clone", "-q", "--shared", child, shared]);
    expect(gitShort(shared, home)).toEqual([]);
    expect(await refusal(shared, home)).toMatch(/alternate object store/);
  },
  REPOSITORY_CAP,
);

test(
  "core.checkStat=minimal refuses by name",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-check-stat-"));
    const home = scratch.path;
    const minimal = committedRepository(home, "minimal");
    git(minimal, home, ["config", "core.checkStat", "minimal"]);
    expect(await refusal(minimal, home)).toMatch(/core\.checkStat/);
  },
  REPOSITORY_CAP,
);

test(
  "a directory as core.attributesFile reads as no attributes, as git passes it over",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-attributes-directory-"));
    const home = scratch.path;
    const attributed = committedRepository(home, "attributed");
    mkdirSync(join(attributed, "rules"));
    git(attributed, home, ["config", "core.attributesFile", "rules"]);
    writeFileSync(join(attributed, "notes.txt"), "changed\n");
    expect(await same(attributed, home)).toEqual([" M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "a refused status.renames beside a later valid one leaves the status unavailable; a refused core.quotePath refuses by name",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-doubled-settings-"));
    const home = scratch.path;
    const doubled = committedRepository(home, "doubled");
    git(doubled, home, ["config", "status.renames", "bogus"]);
    git(doubled, home, ["config", "--add", "status.renames", "true"]);
    expect(() => gitShort(doubled, home)).toThrow();
    expect(git(doubled, home, ["branch", "--show-current"])).toBe("main");
    expect((await read(doubled, home)).kind).toBe("unavailable");
    git(doubled, home, ["config", "--unset-all", "status.renames"]);
    git(doubled, home, ["config", "core.quotePath", "maybe"]);
    git(doubled, home, ["config", "--add", "core.quotePath", "false"]);
    expect(() => gitShort(doubled, home)).toThrow();
    expect(await refusal(doubled, home)).toMatch(/core\.quotePath/);
  },
  REPOSITORY_CAP,
);

test(
  "a NUL ends an ignore rule, and a bracket class named like an inherited property matches as git matches it",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-nul-and-proto-"));
    const home = scratch.path;
    const nulled = committedRepository(home, "nulled");
    writeFileSync(join(nulled, ".gitignore"), Buffer.from("x\0b\n", "latin1"));
    writeFileSync(join(nulled, "x"), "x\n");
    expect(await same(nulled, home)).toEqual(["?? .gitignore"]);
    writeFileSync(join(nulled, ".gitignore"), "[[:__proto__:]]\n[[:constructor:]]\n");
    expect(await same(nulled, home)).toEqual(["?? .gitignore", "?? x"]);
  },
  REPOSITORY_CAP,
);

test(
  "a pipe as a rule file is never opened (git blocks on one it opens as an attributes file, so the reader alone is held)",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-pipe-rules-"));
    const home = scratch.path;
    // git itself blocks on a pipe it opens as an attributes file, so the reader alone is held here: it never
    // opens one, and reads the tree as clean.
    const piped = committedRepository(home, "piped");
    execFileSync("mkfifo", [join(piped, ".gitattributes")]);
    expect(await read(piped, home)).toEqual({ kind: "lines", lines: [] });
    rmSync(join(piped, ".gitattributes"));
    execFileSync("mkfifo", [join(piped, "attributes")]);
    git(piped, home, ["config", "core.attributesFile", "attributes"]);
    expect(await read(piped, home)).toEqual({ kind: "lines", lines: [] });
  },
  REPOSITORY_CAP,
);

test(
  "an intent-to-add gitlink is added where its checkout stands and removed where it is gone; an intent-to-add file replaced by a checkout is added",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-ita-checkout-"));
    const home = scratch.path;
    const source = committedRepository(home, "source");
    const promised = committedRepository(home, "promised");
    git(home, home, ["clone", "-q", source, join(promised, "b")]);
    git(promised, home, ["-c", "advice.addEmbeddedRepo=false", "add", "-N", "b"]);
    expect(await same(promised, home)).toEqual([" A b"]);
    renameSync(join(promised, "b"), join(promised, "b-away"));
    expect(await same(promised, home)).toEqual([" D b", "?? b-away/"]);
    renameSync(join(promised, "b-away"), join(promised, "b"));
    writeFileSync(join(promised, "c"), "c\n");
    git(promised, home, ["add", "-N", "c"]);
    rmSync(join(promised, "c"));
    git(home, home, ["clone", "-q", source, join(promised, "c")]);
    expect(await same(promised, home)).toEqual([" A b", " A c"]);
  },
  REPOSITORY_CAP,
);

test(
  "a link in a path's own directories reads every path under it as removed (has_symlink_leading_path)",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-leading-link-"));
    const home = scratch.path;
    const source = committedRepository(home, "source");
    const linked = committedRepository(home, "linked");
    mkdirSync(join(linked, "dirs"));
    cpSync(source, join(linked, "dirs", "inner"), { recursive: true });
    git(linked, home, [
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${git(source, home, ["rev-parse", "HEAD"])},dirs/inner`,
    ]);
    writeFileSync(join(linked, "dirs", "t"), "t\n");
    git(linked, home, ["add", "dirs/t"]);
    git(linked, home, ["commit", "-q", "-m", "dirs"], "2026-01-02T10:00:00Z");
    renameSync(join(linked, "dirs"), join(linked, "dirs2"));
    symlinkSync("dirs2", join(linked, "dirs"));
    expect(await same(linked, home)).toEqual([
      " D dirs/inner",
      " D dirs/t",
      "?? dirs",
      "?? dirs2/",
    ]);
  },
  REPOSITORY_CAP,
);

test(
  "a nested repository declared bare in a tracked file's place is a change (check_removed resolves its HEAD alone)",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-nested-bare-"));
    const home = scratch.path;
    const source = committedRepository(home, "source");
    const bare = committedRepository(home, "bare");
    rmSync(join(bare, "notes.txt"));
    git(home, home, ["clone", "-q", source, join(bare, "notes.txt")]);
    git(join(bare, "notes.txt"), home, ["config", "core.bare", "true"]);
    expect(await same(bare, home)).toEqual([" M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "a file whose recorded stat matches the tree's reads unchanged whatever its bytes, until its time moves",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-trusted-stat-"));
    const home = scratch.path;
    // The stat git trusts: the file's size and times as the index recorded them, the change time aside under
    // core.trustctime=false, so a rewrite of the same size with its modification time restored is unchanged to
    // git and to the reader, the bytes notwithstanding.
    const trusted = committedRepository(home, "trusted");
    git(trusted, home, ["config", "core.trustctime", "false"]);
    writeFileSync(join(trusted, "a"), "abc\n");
    git(trusted, home, ["add", "a"]);
    git(trusted, home, ["commit", "-q", "-m", "a"], "2026-01-02T10:00:00Z");
    const past = new Date("2020-01-01T00:00:00Z");
    utimesSync(join(trusted, "a"), past, past);
    git(trusted, home, ["update-index", "--refresh"]);
    writeFileSync(join(trusted, "a"), "def\n");
    utimesSync(join(trusted, "a"), past, past);
    expect(await same(trusted, home)).toEqual([]);
    // An index whose own time is unset is never racy to git.
    utimesSync(join(trusted, ".git", "index"), new Date(0), new Date(0));
    expect(await same(trusted, home)).toEqual([]);
    utimesSync(join(trusted, "a"), new Date(), new Date());
    expect(await same(trusted, home)).toEqual([" M a"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "every setting git reads is validated as git validates it: a core or diff key git refuses anywhere",
    "refuses by name (every command fails), a status key or a status color git refuses leaves the status",
    "unavailable (the branch and the log still read), a valid color or integer passes, a binary integer",
    "spelling refuses by name as the platform's, an unreadable untracked rule file is passed over",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-validated-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    writeFileSync(join(tree, "u"), "u\n");
    for (const [key, value] of [
      ["core.autocrlf", "bogus"],
      ["core.checkStat", "invalid"],
      ["diff.renames", "bogus"],
      ["color.ui", "bogus"],
      ["core.quotePath", "maybe"],
    ] as const) {
      git(tree, home, ["config", key, value]);
      git(tree, home, ["config", "--add", key, "false"]);
      expect(() => gitShort(tree, home)).toThrow();
      expect([key, await refusal(tree, home)]).toEqual([
        key,
        expect.stringMatching(new RegExp(key.replace(".", "\\."), "i")),
      ]);
      git(tree, home, ["config", "--unset-all", key]);
    }
    for (const [key, value] of [
      ["status.short", "bogus"],
      ["status.aheadBehind", "bogus"],
      ["status.showStash", "bogus"],
      ["status.displayCommentPrefix", "bogus"],
      ["status.relativePaths", "bogus"],
      ["status.renameLimit", "bogus"],
      ["status.submoduleSummary", "bogus"],
      ["color.status", "bogus"],
      ["color.status.untracked", "bogus"],
      ["color.status.untracked", "bright red"],
      ["color.status.untracked", "red green blue"],
      ["color.status.untracked", "256"],
      ["color.status.untracked", "red,bold"],
    ] as const) {
      git(tree, home, ["config", key, value]);
      expect(() => gitShort(tree, home)).toThrow();
      expect(git(tree, home, ["branch", "--show-current"])).toBe("main");
      expect([key, value, (await read(tree, home)).kind]).toEqual([key, value, "unavailable"]);
      git(tree, home, ["config", "--unset-all", key]);
    }
    for (const [key, value] of [
      ["status.submoduleSummary", "10"],
      ["status.renameLimit", "0x10"],
      ["color.status.untracked", "bold red"],
      ["color.status.untracked", "#ff0000"],
      ["color.status.untracked", "brightred"],
      ["color.status.untracked", "Red"],
      ["color.status.untracked", "brightYELLOW"],
      ["color.status.untracked", "DEFAULT"],
      ["color.status.untracked", "Normal"],
      ["color.status.untracked", "RED bold"],
      ["color.status.untracked", "no-bold"],
      ["color.status.untracked", "normal red"],
      ["color.status.untracked", "reset"],
      ["color.status.untracked", "255"],
      ["color.status", "auto"],
      ["color.ui", "always"],
    ] as const) {
      git(tree, home, ["config", key, value]);
      expect([key, value, await same(tree, home)]).toEqual([key, value, ["?? u"]]);
      git(tree, home, ["config", "--unset-all", key]);
    }
    // A color slot with no value fails the status alone (`missing value`); a path setting with no value fails every
    // command; a user-level object format is no format extension to git.
    appendFileSync(join(tree, ".git", "config"), '[color "status"]\n\tuntracked\n');
    expect(() => gitShort(tree, home)).toThrow();
    expect(git(tree, home, ["branch", "--show-current"])).toBe("main");
    expect((await read(tree, home)).kind).toBe("unavailable");
    git(tree, home, ["config", "--unset-all", "color.status.untracked"]);
    for (const key of ["excludesFile", "attributesFile"]) {
      appendFileSync(join(tree, ".git", "config"), `[core]\n\t${key}\n`);
      expect(() => gitShort(tree, home)).toThrow();
      expect(() => git(tree, home, ["branch", "--show-current"])).toThrow();
      expect(await refusal(tree, home)).toMatch(new RegExp(`core\\.${key}`));
      git(tree, home, ["config", "--unset-all", `core.${key}`]);
    }
    writeFileSync(join(home, ".gitconfig"), "[extensions]\n\tobjectFormat = sha256\n");
    expect(await same(tree, home)).toEqual(["?? u"]);
    rmSync(join(home, ".gitconfig"));
    git(tree, home, ["config", "status.showUntrackedFiles", "0b1"]);
    expect(await refusal(tree, home)).toMatch(/binary spelling/);
    git(tree, home, ["config", "--unset", "status.showUntrackedFiles"]);

    writeFileSync(join(tree, ".gitignore"), "u\n");
    chmodSync(join(tree, ".gitignore"), 0o000);
    expect(await same(tree, home)).toEqual(["?? .gitignore", "?? u"]);
    chmodSync(join(tree, ".gitignore"), 0o644);
  },
  REPOSITORY_CAP,
);

test(
  "a linked exclude or attributes file outside the tree is followed, as git follows it",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-linked-rules-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    writeFileSync(join(home, "rules"), "*.tmp\n");
    rmSync(join(tree, ".git", "info", "exclude"), { force: true });
    symlinkSync(join(home, "rules"), join(tree, ".git", "info", "exclude"));
    writeFileSync(join(tree, "a.tmp"), "t\n");
    expect(await same(tree, home)).toEqual([]);
    rmSync(join(tree, ".git", "info", "exclude"));
    mkdirSync(join(home, ".config", "git"), { recursive: true });
    symlinkSync(join(home, "rules"), join(home, ".config", "git", "ignore"));
    expect(await same(tree, home)).toEqual([]);
    writeFileSync(join(home, "attributes"), "notes.txt text\n");
    symlinkSync(join(home, "attributes"), join(tree, ".git", "info", "attributes"));
    writeFileSync(join(tree, "notes.txt"), "probe notes\r\n");
    expect(await refusal(tree, home)).toMatch(/end-of-line or ident rule/);
  },
  REPOSITORY_CAP,
);

test(
  "a pipe among the pack indexes is left out as git leaves it, so neither reader blocks",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-pack-pipe-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    execFileSync("mkfifo", [join(tree, ".git", "objects", "pack", "unrelated.idx")]);
    expect(await same(tree, home)).toEqual([]);
    const outcome = await recentCommits(
      found(tree),
      gitConfiguration(found(tree), home, undefined, []),
      5,
    );
    expect(outcome).toEqual({ kind: "lines", lines: ["74d0105 add notes"] });
  },
  REPOSITORY_CAP,
);

test(
  "an intent-to-add path holding a checked-out repository reads as a change beside any work tree deletion under rename detection, an addition without",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-ita-rename-"));
    const home = scratch.path;
    const source = committedRepository(home, "source");
    const tree = committedRepository(home);
    git(home, home, ["clone", "-q", source, join(tree, "b")]);
    git(tree, home, ["-c", "advice.addEmbeddedRepo=false", "add", "-N", "b"]);
    rmSync(join(tree, "notes.txt"));
    expect(await same(tree, home)).toEqual([" M b", " D notes.txt"]);
    git(tree, home, ["config", "status.renames", "false"]);
    expect(await same(tree, home)).toEqual([" A b", " D notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  "a workspace below the work tree's top under core.worktree refuses by name while git prints relative paths, and reads from the top with status.relativePaths off",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-below-top-"));
    const home = scratch.path;
    const parent = join(home, "parent");
    const inner = join(parent, "inner");
    mkdirSync(inner, { recursive: true });
    git(inner, home, ["init", "-q", "-b", "main"]);
    git(inner, home, ["config", "core.worktree", "../.."]);
    writeFileSync(join(inner, "file"), "f\n");
    git(parent, home, ["--git-dir=inner/.git", "add", "inner/file"]);
    git(parent, home, ["--git-dir=inner/.git", "commit", "-q", "-m", "f"]);
    writeFileSync(join(inner, "file"), "g\n");
    writeFileSync(join(parent, "other"), "o\n");
    const repository = repositoryAt(inner);
    if (repository === undefined) throw new Error("no repository");
    expect(repository.top).toBe(parent);
    const configuration = gitConfiguration(repository, home, undefined, []);
    const below = await shortStatus(repository, configuration, home, inner, SHORT_COMMAND);
    expect(below.kind).toBe("refused");
    if (below.kind === "refused") expect(below.state).toMatch(/relative to the workspace/);
    git(inner, home, ["config", "status.relativePaths", "false"]);
    const fromTop = await shortStatus(
      repository,
      gitConfiguration(repository, home, undefined, []),
      home,
      inner,
      SHORT_COMMAND,
    );
    expect(fromTop).toEqual({ kind: "lines", lines: [" M inner/file", "?? other"] });
    expect(gitShort(inner, home)).toEqual([" M inner/file", "?? other"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "the odd entries git passes over or refuses, as git does: a link looping on itself over a",
    "tracked directory is passed over, a tracked `...` refuses by name (the library's own",
    "refusal), an unreadable directory is passed over, untracked or holding tracked files, a",
    "pattern file past git's size cap reads as no rules, an existing tracked rule file the",
    "reader may not read falls back to the index, a tracked file the reader may not read",
    "compares as a change where its stat moved",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-odd-entries-"));
    const home = scratch.path;
    const looped = committedRepository(home, "looped");
    mkdirSync(join(looped, "bar"));
    writeFileSync(join(looped, "bar", "foo"), "foo\n");
    git(looped, home, ["add", "bar/foo"]);
    git(looped, home, ["commit", "-q", "-m", "bar"], "2026-01-02T10:00:00Z");
    rmSync(join(looped, "bar"), { recursive: true });
    symlinkSync("bar", join(looped, "bar"));
    expect(await same(looped, home)).toEqual(["?? bar"]);

    const dotted = committedRepository(home, "dotted");
    writeFileSync(join(dotted, "..."), "x\n");
    git(dotted, home, ["add", "..."]);
    git(dotted, home, ["commit", "-q", "-m", "dots"], "2026-01-02T10:00:00Z");
    writeFileSync(join(dotted, "..."), "y\n");
    expect(gitShort(dotted, home)).toEqual([" M ..."]);
    expect(await refusal(dotted, home)).toMatch(/refuses as unsafe/);

    const closed = committedRepository(home, "closed");
    mkdirSync(join(closed, "sub"));
    writeFileSync(join(closed, "sub", "file"), "x\n");
    chmodSync(join(closed, "sub"), 0o000);
    try {
      expect(await same(closed, home)).toEqual([]);
    } finally {
      chmodSync(join(closed, "sub"), 0o755);
    }
    // A tracked file below such a directory fails git's lstat, which it reports and passes over.
    git(closed, home, ["add", "sub/file"]);
    git(closed, home, ["commit", "-q", "-m", "sub"], "2026-01-02T10:00:00Z");
    writeFileSync(join(closed, "sub", "file"), "y\n");
    chmodSync(join(closed, "sub"), 0o000);
    try {
      expect(await same(closed, home)).toEqual([]);
    } finally {
      chmodSync(join(closed, "sub"), 0o755);
    }

    const huge = committedRepository(home, "huge");
    writeFileSync(join(huge, ".gitignore"), "x\n#");
    truncateSync(join(huge, ".gitignore"), 100 * 1024 * 1024);
    writeFileSync(join(huge, "x"), "x\n");
    expect(await same(huge, home)).toEqual(["?? .gitignore", "?? x"]);

    const masked = committedRepository(home, "masked");
    writeFileSync(join(masked, ".gitignore"), "*.tmp\n");
    git(masked, home, ["add", ".gitignore"]);
    git(masked, home, ["commit", "-q", "-m", "ignore"], "2026-01-02T10:00:00Z");
    git(masked, home, ["update-index", "--skip-worktree", ".gitignore"]);
    writeFileSync(join(masked, "file.tmp"), "t\n");
    chmodSync(join(masked, ".gitignore"), 0o000);
    try {
      expect(await same(masked, home)).toEqual([]);
    } finally {
      chmodSync(join(masked, ".gitignore"), 0o644);
    }
    // A tracked file the reader may not read compares as git compares it: its open fails, so a stat that moved
    // reads as a change; the index's rules stand in for an unreadable ignore file under skip-worktree alone.
    git(masked, home, ["update-index", "--no-skip-worktree", ".gitignore"]);
    chmodSync(join(masked, ".gitignore"), 0o000);
    try {
      expect(await same(masked, home)).toEqual([" M .gitignore", "?? file.tmp"]);
    } finally {
      chmodSync(join(masked, ".gitignore"), 0o644);
    }
  },
  REPOSITORY_CAP,
);

test(
  "the color grammar as color_parse reads it: `reset` anywhere in any letter case, signed and zero-padded numbers from -1 to 255, names and attributes in lower case alone, an unknown slot passed over; a binary spelling of a status key refuses by name",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-color-grammar-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    writeFileSync(join(tree, "u"), "u\n");
    for (const value of [
      "reset bold red",
      "-1",
      "+1",
      "0001",
      "RESET",
      "reset reset",
      "red reset",
      "nobold red",
    ]) {
      git(tree, home, ["config", "color.status.untracked", value]);
      expect([value, await same(tree, home)]).toEqual([value, ["?? u"]]);
    }
    for (const value of ["-2", "Bold Red"]) {
      git(tree, home, ["config", "color.status.untracked", value]);
      expect(() => gitShort(tree, home)).toThrow();
      expect([value, (await read(tree, home)).kind]).toEqual([value, "unavailable"]);
    }
    git(tree, home, ["config", "--unset", "color.status.untracked"]);
    git(tree, home, ["config", "color.status.bogusslot", "bogus"]);
    expect(await same(tree, home)).toEqual(["?? u"]);
    git(tree, home, ["config", "--unset", "color.status.bogusslot"]);
    git(tree, home, ["config", "status.branch", "0b1"]);
    expect(await refusal(tree, home)).toMatch(/binary spelling/);
  },
  REPOSITORY_CAP,
);

test(
  "the reading writes nothing: a touched tracked file leaves the index byte for byte",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-readonly-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    const index = join(tree, ".git", "index");
    const before = readFileSync(index);
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(tree, "notes.txt"), later, later);

    expect(await lines(tree, home)).toEqual([]);
    expect(readFileSync(index).equals(before)).toBe(true);
  },
  REPOSITORY_CAP,
);

test(
  [
    "documented states beyond the matrix, as git reads them: a normalizing attribute added after a file was",
    "committed with what it normalizes refuses by name where git reads the file; a pack index of version 1",
    "refuses by name; a tracked path under objects/pack is a work tree path; an excludes or attributes file",
    "under a file, through a looping link, or under a closed directory reads as none; a tracked attributes",
    "file under a looped directory is passed over; a checkout under intent-to-add beside a change under copy",
    "detection reads as changed",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-documented-"));
    const home = scratch.path;

    const renormalized = committedRepository(home, "renormalized");
    writeFileSync(join(renormalized, "raw.txt"), "a\r\nb\r\n");
    git(renormalized, home, ["add", "raw.txt"]);
    git(renormalized, home, ["commit", "-q", "-m", "raw"], "2026-01-02T10:00:00Z");
    writeFileSync(join(renormalized, ".gitattributes"), "*.txt text\n");
    git(renormalized, home, ["add", ".gitattributes"]);
    git(renormalized, home, ["commit", "-q", "-m", "attributes"], "2026-01-02T10:01:00Z");
    const past = new Date("2026-01-01T00:00:00Z");
    utimesSync(join(renormalized, "raw.txt"), past, past);
    expect(gitShort(renormalized, home)).toEqual([" M raw.txt"]);
    expect(await refusal(renormalized, home)).toMatch(/normalizes/);

    const packed = committedRepository(home, "packed");
    git(packed, home, ["config", "pack.indexVersion", "1"]);
    git(packed, home, ["repack", "-adq"]);
    expect(gitShort(packed, home)).toEqual([]);
    expect(await refusal(packed, home)).toMatch(/pack index/);

    const named = committedRepository(home, "pack-named");
    mkdirSync(join(named, "objects", "pack", "sub"), { recursive: true });
    writeFileSync(join(named, "objects", "pack", "foo.idx"), "x\n");
    writeFileSync(join(named, "objects", "pack", "sub", "file"), "y\n");
    git(named, home, ["add", "objects"]);
    git(named, home, ["commit", "-q", "-m", "objects"], "2026-01-02T10:00:00Z");
    expect(await same(named, home)).toEqual([]);

    const ruled = committedRepository(home, "ruled");
    writeFileSync(join(ruled, "x.tmp"), "t\n");
    writeFileSync(join(home, "plain"), "x\n");
    symlinkSync("cycle", join(home, "cycle"));
    mkdirSync(join(home, "closed"));
    chmodSync(join(home, "closed"), 0o000);
    try {
      for (const file of ["~/plain/missing", "~/cycle", "~/closed/rules"]) {
        for (const key of ["excludesFile", "attributesFile"]) {
          writeFileSync(join(home, ".gitconfig"), `[core]\n\t${key} = ${file}\n`);
          expect([key, file, await same(ruled, home)]).toEqual([key, file, ["?? x.tmp"]]);
        }
      }
    } finally {
      chmodSync(join(home, "closed"), 0o755);
      rmSync(join(home, ".gitconfig"));
    }

    const looped = committedRepository(home, "looped-attributes");
    mkdirSync(join(looped, "d"));
    writeFileSync(join(looped, "d", ".gitattributes"), "* text\n");
    writeFileSync(join(looped, "d", "f"), "f\n");
    git(looped, home, ["add", "d"]);
    git(looped, home, ["commit", "-q", "-m", "d"], "2026-01-02T10:00:00Z");
    rmSync(join(looped, "d"), { recursive: true });
    symlinkSync("d", join(looped, "d"));
    expect(await same(looped, home)).toEqual(["?? d"]);

    const copied = committedRepository(home, "copied");
    mkdirSync(join(copied, "dir"));
    git(join(copied, "dir"), home, ["init", "-q", "-b", "main"]);
    writeFileSync(join(copied, "dir", "inner"), "i\n");
    git(join(copied, "dir"), home, ["add", "inner"]);
    git(join(copied, "dir"), home, ["commit", "-q", "-m", "inner"], "2026-01-02T10:00:00Z");
    git(copied, home, ["add", "-N", "dir"]);
    git(copied, home, ["config", "status.renames", "copies"]);
    appendFileSync(join(copied, "notes.txt"), "more\n");
    expect(await same(copied, home)).toEqual([" M dir", " M notes.txt"]);
    git(copied, home, ["config", "status.renames", "true"]);
    expect(await same(copied, home)).toEqual([" A dir", " M notes.txt"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "HEAD's object is read from the files as git reads them: a loose branch ref in upper case or followed by a",
    "word reads, one holding other bytes refuses by name, a branch named with the refs/heads/ prefix beside an",
    "unborn branch leaves the unborn one unborn; a nested gitfile past git's size cap is a directory; a pattern",
    "file one byte under git's size cap reads its rules",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-head-object-"));
    const home = scratch.path;
    const spelled = committedRepository(home, "spelled");
    const ref = join(spelled, ".git", "refs", "heads", "main");
    const oid = readFileSync(ref, "utf8").trim();
    writeFileSync(ref, `${oid.toUpperCase()}\n`);
    expect(await same(spelled, home)).toEqual([]);
    writeFileSync(ref, `${oid} more\n`);
    expect(await same(spelled, home)).toEqual([]);
    writeFileSync(ref, "not an object\n");
    expect(await refusal(spelled, home)).toMatch(/no object id/);
    writeFileSync(ref, `${oid}\n`);

    const prefixed = committedRepository(home, "prefixed");
    git(prefixed, home, ["branch", "refs/heads/test", "main"]);
    git(prefixed, home, ["symbolic-ref", "HEAD", "refs/heads/test"]);
    expect(await same(prefixed, home)).toEqual(["A  notes.txt"]);

    const sized = committedRepository(home, "sized");
    git(sized, home, ["config", "status.showUntrackedFiles", "all"]);
    mkdirSync(join(sized, "child"));
    writeFileSync(join(sized, "child", ".git"), `gitdir: ../.git\n${"\n".repeat(1024 * 1024)}`);
    writeFileSync(join(sized, "child", "new"), "n\n");
    expect(await same(sized, home)).toEqual(["?? child/new"]);

    const bounded = committedRepository(home, "bounded");
    writeFileSync(join(bounded, ".gitignore"), "x\n#");
    truncateSync(join(bounded, ".gitignore"), 100 * 1024 * 1024 - 1);
    writeFileSync(join(bounded, "x"), "x\n");
    expect(await same(bounded, home)).toEqual(["?? .gitignore"]);
  },
  REPOSITORY_CAP,
);

test(
  [
    "settings and files git reads past their spelling: a branch with a merge ref and no remote has no upstream,",
    "so status.branch prints its header; a .gitattributes opening with a byte order mark is read past it",
  ].join(" "),
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-past-spelling-"));
    const home = scratch.path;
    const tree = committedRepository(home);
    git(tree, home, ["config", "status.branch", "true"]);
    git(tree, home, ["config", "branch.main.merge", "refs/heads/main"]);
    writeFileSync(join(tree, "u"), "u\n");
    expect(await same(tree, home)).toEqual(["## main", "?? u"]);
    git(tree, home, ["config", "branch.main.remote", "origin"]);
    expect(await refusal(tree, home)).toMatch(/upstream/);
    git(tree, home, ["config", "--unset", "branch.main.remote"]);
    git(tree, home, ["config", "--unset", "branch.main.merge"]);
    git(tree, home, ["config", "--unset", "status.branch"]);

    writeFileSync(join(tree, ".gitattributes"), "\uFEFF# * text\n");
    writeFileSync(join(tree, "notes.txt"), "probe notes\r\n");
    expect(await same(tree, home)).toEqual([" M notes.txt", "?? .gitattributes", "?? u"]);
  },
  REPOSITORY_CAP,
);

// A reader for a status that switches no filter off (Codex's porcelain) cannot follow git, which runs the driver
// on a file it compares, so a filter attribute naming even the repository's own driver refuses there, where the
// short form's reader (the driver switched off by `-c filter.<name>.clean=`) compares raw bytes as git does; and a
// porcelain that passes the branch header over reads a branch with an upstream, which the printed header refuses
// for its ahead and behind counts, while an invalid status.branch fails either command.
test("the command decides the filter and branch-header policy: a local filter attribute refuses under none and reads raw under repository; an upstream refuses the printed header and passes the passed one; an invalid status.branch fails both", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-status-command-"));
  const home = scratch.path;
  const tree = committedRepository(home);
  const passed: StatusCommand = { disabledFilters: "none", branchHeader: "passed" };

  git(tree, home, ["config", "filter.rot.clean", "tr a-z A-Z"]);
  writeFileSync(join(tree, ".gitattributes"), "*.txt filter=rot\n");
  git(tree, home, ["add", ".gitattributes"]);
  git(tree, home, ["commit", "-q", "-m", "attributes"]);
  expect(await read(tree, home)).toEqual({ kind: "lines", lines: [] });
  const refused = await read(tree, home, passed);
  expect(refused.kind).toBe("refused");
  if (refused.kind === "refused") expect(refused.state).toMatch(/filter attribute names rot/);

  git(tree, home, ["config", "--unset", "filter.rot.clean"]);
  rmSync(join(tree, ".gitattributes"));
  git(tree, home, ["commit", "-q", "-a", "-m", "no attributes"]);
  git(tree, home, ["config", "status.branch", "true"]);
  git(tree, home, ["config", "branch.main.remote", "origin"]);
  git(tree, home, ["config", "branch.main.merge", "refs/heads/main"]);
  const upstream = await read(tree, home);
  expect(upstream.kind).toBe("refused");
  if (upstream.kind === "refused") expect(upstream.state).toMatch(/upstream/);
  expect(await read(tree, home, passed)).toEqual({ kind: "lines", lines: [] });

  git(tree, home, ["config", "status.branch", "maybe"]);
  expect(await read(tree, home)).toEqual({ kind: "unavailable" });
  expect(await read(tree, home, passed)).toEqual({ kind: "unavailable" });
});
