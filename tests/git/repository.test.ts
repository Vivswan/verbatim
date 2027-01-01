// What git finds for a tree, held against git's own answer on repositories git itself builds: the main checkout
// and its subdirectories, a linked worktree, a bare repository and its worktree, a submodule, a tree through a
// link, a `.git` directory short of a piece, a gitfile naming nothing, a checkout declared bare, a tree on no
// repository, and the two refs the status reminder names through their symbolic chains. The reader stands in for
// `git rev-parse` in the derive, so git is the oracle here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  currentBranch,
  gitOnPath,
  headBranch,
  headTarget,
  keepsReftable,
  nestedRepositoryAt,
  remoteHeadBranch,
  repositoryAt,
} from "../../src/git/repository.ts";
import { CHILD_CAP } from "../helpers/host/constants.ts";
import { gitEnv, scratchRepositories } from "../helpers/host/git.ts";

setDefaultTimeout(CHILD_CAP);

// What `git rev-parse` prints for the three directories at `tree` under `env`, resolved as the reader resolves them.
function gitDirectories(
  tree: string,
  env: Readonly<Record<string, string | undefined>>,
): string[] | undefined {
  if (!existsSync(tree)) return undefined;
  try {
    return execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"],
      { cwd: tree, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    )
      .trimEnd()
      .split("\n");
  } catch (error) {
    if (gitRefused(error)) return undefined;
    throw error;
  }
}

// Whether git itself refused (its exit code for no repository and a broken format), as against a failure to run it.
function gitRefused(error: unknown): boolean {
  return (error as { status?: number }).status === 128;
}

function insideWorkTree(tree: string, env: Readonly<Record<string, string | undefined>>): string {
  if (!existsSync(tree)) return "false";
  try {
    return execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: tree,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (error) {
    if (gitRefused(error)) return "false";
    throw error;
  }
}

test(
  [
    "the repository of a tree is the one git's discovery finds: at a checkout and below it, through a linked",
    "worktree, a bare repository's worktree, a submodule, and a link; none at a bare repository, a checkout",
    "declared bare, a `.git` short of refs, a gitfile naming nothing, or a plain tree",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-repository-"));
    const { repository, linked, plain, withoutGit, env, git } = scratchRepositories(scratch.path);
    const bare = join(scratch.path, "bare.git");
    const ofBare = join(scratch.path, "of-bare");
    const module = join(repository, "module");
    const viaLink = join(scratch.path, "via-link");
    const shortOfRefs = join(scratch.path, "short");
    const brokenGitfile = join(scratch.path, "broken");
    const declaredBare = join(scratch.path, "declared-bare");
    git("clone", "-q", "--bare", repository, bare);
    git("-C", bare, "worktree", "add", "-q", ofBare);
    mkdirSync(join(repository, ".git", "modules"));
    git("init", "-q", "--separate-git-dir", join(repository, ".git", "modules", "module"), module);
    mkdirSync(join(module, "sub"));
    symlinkSync(repository, viaLink);
    mkdirSync(join(shortOfRefs, ".git", "objects"), { recursive: true });
    writeFileSync(join(shortOfRefs, ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(brokenGitfile);
    writeFileSync(join(brokenGitfile, ".git"), "gitdir: nowhere\n");
    git("init", "-q", declaredBare);
    git("-C", declaredBare, "config", "core.bare", "true");

    for (const tree of [
      repository,
      join(repository, "sub"),
      linked,
      join(linked, "sub"),
      ofBare,
      module,
      join(module, "sub"),
      viaLink,
    ]) {
      const found = repositoryAt(tree);
      const [own, common, top] = gitDirectories(tree, env) ?? [];
      expect([tree, found?.own, found?.common, found?.top]).toEqual([tree, own, common, top]);
      expect(insideWorkTree(tree, env)).toBe("true");
    }

    for (const tree of [
      bare,
      declaredBare,
      shortOfRefs,
      brokenGitfile,
      plain,
      withoutGit,
      join(scratch.path, "missing"),
    ]) {
      expect([tree, repositoryAt(tree)]).toEqual([tree, undefined]);
      expect(insideWorkTree(tree, env)).toBe("false");
    }

    expect(gitOnPath(env.PATH)).toBe(true);
    expect(gitOnPath(withoutGit)).toBe(false);
  },
);

test(
  [
    "the branch is what `git branch --show-current` prints through a symbolic chain and a symlink HEAD,",
    "HEAD when detached; the remote's default branch is what the chain from origin/HEAD names with its",
    "prefix cut, main without one, a packed ref or a tag notwithstanding, and refused outside the",
    "remote's refs",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-branch-"));
    const { repository, env, git } = scratchRepositories(scratch.path);
    const found = repositoryAt(repository);
    if (found === undefined) throw new Error("no repository");
    const shown = (): string =>
      execFileSync("git", ["branch", "--show-current"], {
        cwd: repository,
        env,
        encoding: "utf8",
      }).trim();
    const symbolic = (ref: string): string =>
      execFileSync("git", ["symbolic-ref", ref], { cwd: repository, env, encoding: "utf8" }).trim();

    expect(currentBranch(found)).toBe(shown());
    expect(remoteHeadBranch(found)).toBe("main");

    git("-C", repository, "update-ref", "refs/remotes/origin/develop", "HEAD");
    git(
      "-C",
      repository,
      "symbolic-ref",
      "refs/remotes/origin/HEAD",
      "refs/remotes/origin/develop",
    );
    git("-C", repository, "branch", "origin/develop");
    git("-C", repository, "tag", "develop");
    expect(remoteHeadBranch(found)).toBe("develop");
    git("-C", repository, "pack-refs", "--all");
    expect(remoteHeadBranch(found)).toBe("develop");

    // `git symbolic-ref` follows the chain by default, as the harness's reading does.
    git(
      "-C",
      repository,
      "symbolic-ref",
      "refs/remotes/origin/alias",
      "refs/remotes/origin/develop",
    );
    git("-C", repository, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/alias");
    expect(symbolic("refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/develop");
    expect(remoteHeadBranch(found)).toBe("develop");
    // A ref stored as a link elsewhere than into refs/ is followed and its file read, as the files backend does.
    rmSync(join(repository, ".git", "refs", "remotes", "origin", "HEAD"));
    symlinkSync("alias", join(repository, ".git", "refs", "remotes", "origin", "HEAD"));
    expect(symbolic("refs/remotes/origin/HEAD")).toBe("refs/remotes/origin/develop");
    expect(remoteHeadBranch(found)).toBe("develop");
    // A file standing where the remote's directory would be is no symref on the way (git reads ENOTDIR as
    // missing), so the default stands.
    const flat = join(scratch.path, "flat");
    git("init", "-q", "-b", "main", flat);
    writeFileSync(join(flat, "f"), "f\n");
    git("-C", flat, "add", "f");
    git(
      "-C",
      flat,
      "-c",
      "user.name=example",
      "-c",
      "user.email=example-user@example.com",
      "commit",
      "-q",
      "-m",
      "f",
    );
    git("-C", flat, "update-ref", "refs/remotes/origin", "HEAD");
    const flatFound = repositoryAt(flat);
    if (flatFound === undefined) throw new Error("no repository at flat");
    expect(() =>
      execFileSync("git", ["symbolic-ref", "-q", "refs/remotes/origin/HEAD"], {
        cwd: flat,
        env,
        stdio: "pipe",
      }),
    ).toThrow();
    expect(remoteHeadBranch(flatFound)).toBe("main");
    git("-C", repository, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/heads/main");
    expect(() => remoteHeadBranch(found)).toThrow(/outside refs\/remotes\/origin\//);

    const main = shown();
    git("-C", repository, "symbolic-ref", "refs/heads/alias", `refs/heads/${main}`);
    git("-C", repository, "symbolic-ref", "HEAD", "refs/heads/alias");
    expect(shown()).toBe(main);
    expect(currentBranch(found)).toBe(main);

    rmSync(join(repository, ".git", "HEAD"));
    symlinkSync(`refs/heads/${main}`, join(repository, ".git", "HEAD"));
    expect(shown()).toBe(main);
    expect(currentBranch(found)).toBe(main);
    rmSync(join(repository, ".git", "HEAD"));
    writeFileSync(join(repository, ".git", "HEAD"), `ref: refs/heads/${main}\n`);

    git("-C", repository, "checkout", "-q", "--detach");
    expect(shown()).toBe("");
    expect(currentBranch(found)).toBe("HEAD");
    expect(headBranch(found)).toBeUndefined();

    // A branch named HEAD prints as a detached head does, and is a branch to git's configuration all the same.
    git("-C", repository, "update-ref", "refs/heads/HEAD", "HEAD");
    git("-C", repository, "symbolic-ref", "HEAD", "refs/heads/HEAD");
    expect(shown()).toBe("HEAD");
    expect(currentBranch(found)).toBe("HEAD");
    expect(headBranch(found)).toBe("HEAD");
    git("-C", repository, "symbolic-ref", "HEAD", `refs/heads/${main}`);
    git("-C", repository, "update-ref", "-d", "refs/heads/HEAD");

    // git itself prints an error for a HEAD outside refs/heads/, so the reader refuses rather than naming one.
    git("-C", repository, "symbolic-ref", "HEAD", "refs/elsewhere/thing");
    expect(() => shown()).toThrow(/refs\/heads/);
    expect(() => currentBranch(found)).toThrow(/points outside of refs\/heads\//);
    expect(keepsReftable(found)).toBe(false);
  },
);

test(
  [
    "the work tree is where git's format check puts it: none under core.bare in the main checkout, under",
    "the worktree's own config.worktree with the extension on (overriding the common file either way, in",
    "the main checkout and a linked worktree alike), present in a bare repository's linked worktree",
    "without the extension; under core.worktree the tree it names, none from the tree holding `.git`;",
    "a nested checkout declared bare ends discovery with none; the format's version and its extensions",
    "decide whether the repository stands and whether its settings speak; the git directory keeps its",
    "spelling beside its real path, a gitfile's target by its real path whatever its name holds",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-worktree-"));
    const env = gitEnv(scratch.path);
    const identity = ["-c", "user.name=example", "-c", "user.email=example-user@example.com"];
    const git = (...args: string[]): void => {
      execFileSync("git", args, { env, stdio: "ignore" });
    };
    const made = (name: string): string => {
      const tree = join(scratch.path, name);
      git("init", "-q", "-b", "main", tree);
      writeFileSync(join(tree, "f.txt"), "f\n");
      git("-C", tree, "add", "f.txt");
      git("-C", tree, ...identity, "commit", "-q", "-m", "f");

      return tree;
    };
    const agree = (tree: string): string => {
      const found = repositoryAt(tree);
      expect([tree, found === undefined ? "false" : "true"]).toEqual([
        tree,
        insideWorkTree(tree, env),
      ]);

      return found?.top ?? "";
    };

    const worktreeBare = made("worktree-bare");
    git("-C", worktreeBare, "config", "extensions.worktreeConfig", "true");
    writeFileSync(join(worktreeBare, ".git", "config.worktree"), "[core]\n\tbare = true\n");
    expect(agree(worktreeBare)).toBe("");

    const commonBare = made("common-bare");
    git("-C", commonBare, "config", "extensions.worktreeConfig", "true");
    git("-C", commonBare, "config", "core.bare", "true");
    writeFileSync(join(commonBare, ".git", "config.worktree"), "[core]\n\tbare = false\n");
    expect(agree(commonBare)).toBe(commonBare);

    const source = made("source");
    const bare = join(scratch.path, "bare.git");
    git("clone", "-q", "--bare", source, bare);
    const ofBare = join(scratch.path, "of-bare");
    git("-C", bare, "worktree", "add", "-q", ofBare, "main");
    expect(agree(ofBare)).toBe(ofBare);
    git("-C", bare, "config", "extensions.worktreeConfig", "true");
    rmSync(join(bare, "worktrees", "of-bare", "config.worktree"), { force: true });
    expect(agree(ofBare)).toBe("");
    writeFileSync(
      join(bare, "worktrees", "of-bare", "config.worktree"),
      "[core]\n\tbare = false\n",
    );
    expect(agree(ofBare)).toBe(ofBare);

    const elsewhere = made("elsewhere");
    mkdirSync(join(elsewhere, "sub"));
    git("-C", elsewhere, "config", "core.worktree", "../sub");
    expect(agree(elsewhere)).toBe("");
    expect(agree(join(elsewhere, "sub"))).toBe(join(elsewhere, "sub"));
    git("-C", elsewhere, "config", "core.worktree", join(scratch.path, "nowhere"));
    expect(agree(elsewhere)).toBe("");

    const outer = made("outer");
    const inner = made(join("outer", "inner"));
    git("-C", inner, "config", "core.bare", "true");
    expect(agree(inner)).toBe("");
    expect(repositoryAt(join(inner, "deeper-missing"))).toBeUndefined();
    expect(agree(outer)).toBe(outer);

    // The format's version: with none the format's settings say nothing (core.bare included); past git's own, or
    // with an extension git refuses under it, the repository is none; under version 0 an unknown extension is
    // passed over and worktreeConfig honoured.
    const formats = made("formats");
    const formatConfig = join(formats, ".git", "config");
    writeFileSync(formatConfig, "[core]\n\tbare = true\n");
    expect(agree(formats)).toBe(formats);
    writeFileSync(formatConfig, "[core]\n\trepositoryformatversion = 0\n\tbare = true\n");
    expect(agree(formats)).toBe("");
    writeFileSync(formatConfig, "[core]\n\trepositoryformatversion = 2\n");
    expect(agree(formats)).toBe("");
    writeFileSync(
      formatConfig,
      "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tbogus = 1\n",
    );
    expect(agree(formats)).toBe("");
    writeFileSync(
      formatConfig,
      "[core]\n\trepositoryformatversion = 0\n[extensions]\n\tbogus = 1\n\tworktreeConfig = true\n",
    );
    expect(agree(formats)).toBe(formats);
    expect(repositoryAt(formats)?.worktreeConfig).toBe(true);
    writeFileSync(
      formatConfig,
      "[core]\n\trepositoryformatversion = 0\n[extensions]\n\trefStorage = files\n",
    );
    expect(agree(formats)).toBe("");
    writeFileSync(formatConfig, "[core]\n[extensions]\n\tworktreeConfig = true\n");
    writeFileSync(join(formats, ".git", "config.worktree"), "[core]\n\tbare = true\n");
    expect(agree(formats)).toBe(formats);
    expect(repositoryAt(formats)?.worktreeConfig).toBe(false);
    // The extensions a later format introduced, git's own list: accepted under version 1, refused under 0; an
    // unknown name (a subsection makes one) and a value git does not read refuse the repository under 1.
    for (const [text, expected] of [
      [
        "[core]\n\trepositoryformatversion = 1\n[extensions]\n\tsubmodulePathConfig = true\n",
        formats,
      ],
      ["[core]\n\trepositoryformatversion = 0\n[extensions]\n\tsubmodulePathConfig = true\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tnoop-v1 = 1\n", formats],
      ['[core]\n\trepositoryformatversion = 1\n[extensions "foo"]\n\tbar = true\n', ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = unknown\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = files\n", formats],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tobjectFormat = sha512\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpreciousObjects = maybe\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = FILES\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = files://x\n", formats],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tobjectFormat = SHA1\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tpartialClone\n", ""],
      ["[core]\n\trepositoryformatversion = 1\n[extensions]\n\tnoop-v1\n", formats],
      ["[core]\n\trepositoryformatversion = -1\n\tbare = true\n", formats],
      ["[core]\n\trepositoryformatversion = -2\n\tbare = true\n", ""],
      ["[core]\n\trepositoryformatversion = -2\n[extensions]\n\tunknown = true\n", formats],
      ["[core]\n\trepositoryformatversion = -2\n[extensions]\n\tpreciousObjects = nah\n", ""],
      ["[core]\n\trepositoryformatversion = -2147483649\n", ""],
      ["[core]\n\tbare = true\n[extensions]\n\tworktreeConfig = bad\n", ""],
      ["[core]\n[extensions]\n\tbogus = whatever\n\tpreciousObjects = nah\n", ""],
      ["[core]\n[extensions]\n\trefStorage = bogus\n", ""],
      ["[core]\n[extensions]\n\tpartialClone\n", ""],
    ] as const) {
      writeFileSync(formatConfig, text);
      expect([text, agree(formats)]).toEqual([text, expected]);
    }
    // An empty commondir file is a failed read to git, and a refs or objects directory without search permission
    // is no git directory to it.
    const broken = made("broken");
    writeFileSync(join(broken, ".git", "commondir"), "");
    expect(agree(broken)).toBe("");
    rmSync(join(broken, ".git", "commondir"));
    chmodSync(join(broken, ".git", "refs"), 0o000);
    try {
      expect(agree(broken)).toBe("");
    } finally {
      chmodSync(join(broken, ".git", "refs"), 0o755);
    }
    expect(agree(broken)).toBe(broken);

    // Below the cleared version the worktree's file is never read, so its core.bare says nothing.
    writeFileSync(
      formatConfig,
      "[core]\n\trepositoryformatversion = -2\n[extensions]\n\tworktreeConfig = true\n",
    );
    writeFileSync(join(formats, ".git", "config.worktree"), "[core]\n\tbare = true\n");
    expect(agree(formats)).toBe(formats);

    // A gitfile's path keeps its spelling for the kernel: a `..` after a link goes through the link.
    const aliased = join(scratch.path, "aliased");
    mkdirSync(join(aliased, "deep", "dir"), { recursive: true });
    const db = join(aliased, "deep", "db");
    git("init", "-q", "-b", "main", "--separate-git-dir", db, join(aliased, "work"));
    symlinkSync(join(aliased, "deep", "dir"), join(aliased, "work", "alias"));
    writeFileSync(join(aliased, "work", ".git"), "gitdir: alias/../db\n");
    writeFileSync(join(aliased, "work", "f.txt"), "f\n");
    git("-C", join(aliased, "work"), "add", "f.txt");
    git("-C", join(aliased, "work"), ...identity, "commit", "-q", "-m", "f");
    expect(agree(join(aliased, "work"))).toBe(join(aliased, "work"));

    // A commondir holding a line end alone names the directory itself; one naming `.` beside core.bare reads as
    // a linked worktree's, where the common file's bare says nothing (git records the file's presence).
    const lined = made("lined");
    writeFileSync(join(lined, ".git", "commondir"), "\n");
    expect(agree(lined)).toBe(lined);
    const dotted = made("dotted");
    writeFileSync(join(dotted, ".git", "commondir"), ".\n");
    git("-C", dotted, "config", "core.bare", "true");
    expect(agree(dotted)).toBe(dotted);

    const configured = join(scratch.path, "configured");
    git("-c", "init.defaultSubmodulePathConfig=true", "init", "-q", "-b", "main", configured);
    expect(agree(configured)).toBe(configured);

    // A gitfile git writes with a line end inside the directory's name reads whole; its target is spelled by
    // its real path, as git resolves it on reading.
    const separate = join(scratch.path, "separate");
    const oddGitdir = join(scratch.path, "odd\ngitdir");
    git("init", "-q", "-b", "main", "--separate-git-dir", oddGitdir, separate);
    writeFileSync(join(separate, "f.txt"), "f\n");
    git("-C", separate, "add", "f.txt");
    git("-C", separate, ...identity, "commit", "-q", "-m", "f");
    expect(agree(separate)).toBe(separate);
    expect(repositoryAt(separate)?.spelled).toBe(oddGitdir);

    // The git directory as git spells it stands beside its real path: a `.git` that is a link to a directory
    // elsewhere is spelled under the tree.
    const linkedDirectory = made("linked-directory");
    const elsewhereGit = join(scratch.path, "elsewhere.gitdir");
    renameSync(join(linkedDirectory, ".git"), elsewhereGit);
    symlinkSync(elsewhereGit, join(linkedDirectory, ".git"));
    const spelled = repositoryAt(linkedDirectory);
    expect(spelled?.own).toBe(elsewhereGit);
    expect(spelled?.spelled).toBe(join(linkedDirectory, ".git"));
  },
);

test(
  [
    "HEAD reads as git reads it: a `ref:` followed by any of git's whitespace (a line end included) or",
    "none, and a detached object id in upper case, each a work tree with the branch git names; what a",
    "nested `.git` entry is follows git's own check: an empty directory, a file of no gitdir line, a",
    "gitfile naming a regular file, a dangling link, a pipe, and a link to the containing repository's own",
    "git directory are none, a gitfile or link naming a git directory is one",
  ].join(" "),
  () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-head-"));
    const { repository, env } = scratchRepositories(scratch.path);
    const shown = (): string =>
      execFileSync("git", ["branch", "--show-current"], {
        cwd: repository,
        env,
        encoding: "utf8",
      }).trim();
    const head = join(repository, ".git", "HEAD");
    const main = shown();
    for (const spelling of [
      `ref:  refs/heads/${main}\n`,
      `ref:refs/heads/${main}\n`,
      `ref:\trefs/heads/${main}`,
    ]) {
      writeFileSync(head, spelling);
      expect(shown()).toBe(main);
      const found = repositoryAt(repository);
      if (found === undefined) throw new Error(`no repository under ${JSON.stringify(spelling)}`);
      expect(currentBranch(found)).toBe(main);
      expect(headTarget(found)).toEqual({ ref: `refs/heads/${main}` });
      expect(insideWorkTree(repository, env)).toBe("true");
    }

    const oid = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repository,
      env,
      encoding: "utf8",
    }).trim();
    writeFileSync(head, `${oid.toUpperCase()}\n`);
    expect(shown()).toBe("");
    expect(insideWorkTree(repository, env)).toBe("true");
    const detached = repositoryAt(repository);
    if (detached === undefined) throw new Error("no repository under an upper-case id");
    expect(currentBranch(detached)).toBe("HEAD");
    expect(headTarget(detached)).toEqual({ oid });

    const own = detached.own;
    const nested = join(repository, "nested");
    mkdirSync(join(nested, ".git"), { recursive: true });
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    rmSync(join(nested, ".git"), { recursive: true });
    writeFileSync(join(nested, ".git"), "garbage\n");
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    writeFileSync(join(nested, ".git"), "gitdir: /nonexistent\n");
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    // A gitfile naming a regular file names no git directory.
    writeFileSync(join(nested, ".git"), "gitdir: ../f.txt\n");
    writeFileSync(join(repository, "f.txt"), "f\n");
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    // A gitfile naming the containing repository's own git directory is a repository of its own to git, which
    // compares the `.git` entry's own real path (the file's); a link to that directory is git's own and none; a
    // dangling link none; a link to another repository's git directory one.
    writeFileSync(join(nested, ".git"), "gitdir: ../.git\n");
    expect(nestedRepositoryAt(nested, own)).toBe(true);
    rmSync(join(nested, ".git"));
    symlinkSync("../.git", join(nested, ".git"));
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    rmSync(join(nested, ".git"));
    symlinkSync("/nonexistent", join(nested, ".git"));
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    rmSync(join(nested, ".git"));
    execFileSync("mkfifo", [join(nested, ".git")]);
    expect(nestedRepositoryAt(nested, own)).toBe(false);
    // Discovery from under that pipe stops with git's error, as git's does, and names no repository.
    expect(insideWorkTree(nested, env)).toBe("false");
    expect(repositoryAt(nested)).toBeUndefined();
    rmSync(join(nested, ".git"));
    const other = join(scratch.path, "other.git");
    execFileSync("git", ["init", "-q", "--bare", other], { env });
    symlinkSync(other, join(nested, ".git"));
    expect(nestedRepositoryAt(nested, own)).toBe(true);
    rmSync(join(nested, ".git"));
    execFileSync("git", ["init", "-q", nested], { env });
    expect(nestedRepositoryAt(nested, own)).toBe(true);
    expect(nestedRepositoryAt(join(repository, "sub"), own)).toBe(false);

    // A line end is whitespace to git after `ref:` too.
    writeFileSync(head, `ref:\nrefs/heads/${main}\n`);
    expect(shown()).toBe(main);
    const broken = repositoryAt(repository);
    if (broken === undefined) throw new Error("no repository under a line end after ref:");
    expect(currentBranch(broken)).toBe(main);
    // validate_headref reads 255 bytes: a `refs/` past them is no HEAD to git.
    writeFileSync(head, `ref:${" ".repeat(247)}refs/heads/${main}\n`);
    expect(insideWorkTree(repository, env)).toBe("false");
    expect(repositoryAt(repository)).toBeUndefined();
    writeFileSync(head, `ref:${" ".repeat(246)}refs/heads/${main}\n`);
    expect(insideWorkTree(repository, env)).toBe("true");
    expect(repositoryAt(repository)).toBeDefined();
    writeFileSync(head, `ref: refs/heads/${main}\n`);
  },
);

test("an unborn branch names itself, as git does, and a reftable repository is told by its extension", () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-git-unborn-"));
  const tree = join(scratch.path, "unborn");
  mkdirSync(tree);
  execFileSync("git", ["init", "-q", "-b", "trunk", tree], { env: gitEnv(scratch.path) });
  const found = repositoryAt(tree);
  if (found === undefined) throw new Error("no repository");

  expect(currentBranch(found)).toBe("trunk");
  expect(remoteHeadBranch(found)).toBe("main");

  const tabled = join(scratch.path, "tabled");
  execFileSync("git", ["init", "-q", "--ref-format=reftable", tabled], {
    env: gitEnv(scratch.path),
  });
  const table = repositoryAt(tabled);
  if (table === undefined) throw new Error("no reftable repository");
  expect(keepsReftable(table)).toBe(true);
  // The URI spelling of the backend is the same backend to git (ref_storage_format_by_name).
  writeFileSync(
    join(tabled, ".git", "config"),
    `${readFileSync(join(tabled, ".git", "config"), "utf8").replace(/refstorage = reftable/i, "refStorage = reftable://")}`,
  );
  expect(
    execFileSync("git", ["rev-parse", "--show-ref-format"], {
      cwd: tabled,
      env: gitEnv(scratch.path),
      encoding: "utf8",
    }).trim(),
  ).toBe("reftable");
  const uriTable = repositoryAt(tabled);
  if (uriTable === undefined) throw new Error("no reftable repository under the URI spelling");
  expect(keepsReftable(uriTable)).toBe(true);
  expect(
    execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: tabled,
      env: gitEnv(scratch.path),
      encoding: "utf8",
    }).trim(),
  ).toBe("true");
});
