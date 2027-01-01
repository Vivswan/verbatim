// The host's git as tests run it: one runner, under a user home's environment with an example identity and clock, and
// one initializer, so every repository a test makes is built the same way and a sha an expectation names is the one
// git makes.
//
// Two repositories on top of them. A scratch repository with a linked worktree serves every test that reads a
// tree's repository facts, so the worktree, project and layout readings are held against the same controls. A
// repository whose origin a user home's git configuration rewrites is the control for a placement that must carry
// that configuration into the fence: git reads the origin under HOME on both sides.
//
// git runs with the test's own PATH and nothing else of its environment, as the slot rules run it, unless the
// environment is the reading's point and the test gives its own; every value is an example, hand-authored.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { outputFileSync } from "fs-extra/esm";
import { type Collected, runCollectedSync } from "../../../src/sandbox/process/util.ts";

/** The rewrite as a user-level configuration file holds it: `example:` becomes `https://example.com/`. */
export const REWRITE_CONFIGURATION = '[url "https://example.com/"]\n\tinsteadOf = example:\n';

/** The origin the repository names, as spelled. */
export const SPELLED_ORIGIN = "example:octocat/Example.git";

/** The origin as git reads it under the rewrite. */
export const REWRITTEN_ORIGIN = "https://example.com/octocat/Example.git";

/** The rewritten origin's host and path as opencode's project id normalizes them (GAPS `project-id`): the host lowercased, the path without its `.git`. */
export const NORMALIZED_ORIGIN = "example.com/octocat/Example";

// The identity a test's commits carry, so a sha an expectation names is the one git makes.
const EXAMPLE_IDENTITY = {
  GIT_AUTHOR_NAME: "Example User",
  GIT_AUTHOR_EMAIL: "example-user@example.com",
  GIT_COMMITTER_NAME: "Example User",
  GIT_COMMITTER_EMAIL: "example-user@example.com",
};

// The clock a test's commits are stamped with where the call names no other, for the same reason.
const EXAMPLE_CLOCK = "2026-01-01T10:00:00Z";

/** What one collected git command runs with beyond the defaults every test shares. */
export interface GitRun {
  /** The author's and committer's clock, the example clock unless given. */
  readonly date?: string;

  /** Configuration given on the command line, each `key=value` a `-c` pair before the arguments. */
  readonly config?: readonly string[];

  /** Milliseconds the command may run before it is killed, unbounded unless given. */
  readonly timeout?: number;
}

/**
 * The trees laid under a scratch directory: a repository with one commit and a `sub`, its linked worktree with a
 * `sub`, a plain directory, and a directory holding no git; `git` runs under `gitEnv` with the scratch as the home,
 * the machine's configuration out.
 */
export interface ScratchRepositories {
  readonly repository: string;
  readonly linked: string;
  readonly plain: string;
  readonly withoutGit: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  git(...args: string[]): void;
}

/** The environment git runs under for `userHome`: the caller's PATH, that home, and the system configuration kept out; for a test that runs git itself where an exit other than 0 is an answer (check-ignore). */
export function gitEnv(userHome: string): Record<string, string> {
  return { PATH: process.env.PATH ?? "", HOME: userHome, GIT_CONFIG_NOSYSTEM: "1" };
}

/**
 * Run git at `cwd` under `env` whole, the example identity and `run.date` as the author's and committer's clock, and
 * collect what it did: the exit code, stdout and stderr, a refusal among them, for a test whose reading is the
 * command's verdict (a hook's). A command that cannot start throws.
 */
export function gitCollected(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
  run: GitRun = {},
): Collected {
  const date = run.date ?? EXAMPLE_CLOCK;
  const config = (run.config ?? []).flatMap((pair) => ["-c", pair]);

  return runCollectedSync(["git", ...config, ...args], {
    cwd,
    env: { ...env, ...EXAMPLE_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    timeout: run.timeout,
  });
}

/**
 * Run git at `cwd` under `userHome`'s environment (gitEnv), the example identity and `date` as the author's and
 * committer's clock; the trimmed stdout. A failing command throws with git's own stderr in the message.
 */
export function git(
  cwd: string,
  userHome: string,
  args: readonly string[],
  date = EXAMPLE_CLOCK,
): string {
  const ran = gitCollected(cwd, gitEnv(userHome), args, { date });
  if (ran.code !== 0) {
    throw new Error(`git ${args.join(" ")} exited ${ran.code}: ${ran.stderr.trim()}`);
  }

  return ran.stdout.trim();
}

/**
 * Make `tree` a repository on an unborn `main`, git making the directory and its missing parents, run under
 * `userHome`; `gitDir` puts its git directory there (`--separate-git-dir`), as a submodule's sits under the
 * superproject's `.git/modules`.
 */
export function initRepository(tree: string, userHome: string, gitDir?: string): void {
  const separate = gitDir === undefined ? [] : ["--separate-git-dir", gitDir];
  git(userHome, userHome, ["init", "-q", "-b", "main", ...separate, tree]);
}

/** A repository of one commit on `main`, `74d0105 add notes` over `notes.txt`, made by git at `scratch/<name>` under `scratch` as the home. */
export function committedRepository(scratch: string, name = "work"): string {
  const workspace = join(scratch, name);
  initRepository(workspace, scratch);
  writeFileSync(join(workspace, "notes.txt"), "probe notes\n");
  git(workspace, scratch, ["add", "notes.txt"]);
  git(workspace, scratch, ["commit", "-q", "-m", "add notes"]);

  return workspace;
}

/**
 * Write the rewrite into `userHome` at `file` (`.gitconfig`, or another of git's user-level files) and make
 * `workspace` a repository naming the spelled origin; with `commit`, its files go in as one commit under an example
 * identity.
 */
export function rewrittenRepository(
  userHome: string,
  workspace: string,
  options: { readonly file?: string; readonly commit?: boolean } = {},
): void {
  const configuration = join(userHome, options.file ?? ".gitconfig");
  outputFileSync(configuration, REWRITE_CONFIGURATION);
  initRepository(workspace, userHome);
  git(workspace, userHome, ["remote", "add", "origin", SPELLED_ORIGIN]);
  if (options.commit !== true) return;

  git(workspace, userHome, ["add", "."]);
  git(workspace, userHome, ["commit", "-q", "-m", "notes"]);
}

/** The origin git reads at `tree` under `userHome`: through the rewrite where that home carries it, as spelled where it does not. */
export function originUnder(userHome: string, tree: string): string {
  return git(tree, userHome, ["remote", "get-url", "origin"]);
}

/** Lay the trees under `scratch`, a directory that exists and is removed by its owner. */
export function scratchRepositories(scratch: string): ScratchRepositories {
  const repository = join(scratch, "repository");
  const linked = join(scratch, "linked");
  const plain = join(scratch, "plain");
  const withoutGit = join(scratch, "without-git");
  const env = gitEnv(scratch);
  initRepository(repository, scratch);
  git(repository, scratch, ["commit", "-q", "--allow-empty", "-m", "scratch"]);
  git(repository, scratch, ["worktree", "add", "-q", linked]);
  mkdirSync(join(repository, "sub"));
  mkdirSync(join(linked, "sub"));
  mkdirSync(plain);
  mkdirSync(withoutGit);

  return {
    repository,
    linked,
    plain,
    withoutGit,
    env,
    git: (...args) => {
      git(scratch, scratch, args);
    },
  };
}
