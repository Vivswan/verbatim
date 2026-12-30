// The project id 2.6.7 resolves for a directory (packages/core/src/project.ts resolve and gitDiscover, git.ts): the
// session row's project_id and the request's x-opencode-project header carry it, so the writer and the derive spell
// it by one rule. git runs as the harness runs it, without the network: the configured origin is read as text.
import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { FSUtil } from "@opencode/util/fs-util";
import { Hash } from "@opencode/util/hash";
import {
  GIT_DIRECTORIES_ARGS,
  type GitDirectories,
  gitDirectoriesOf,
  runCollectedSync,
} from "../../../sandbox/process/util.ts";
import { repositoryRoot } from "../../../shared/fs.ts";
import type { HomePath, Placement } from "../../contract/records.ts";

// The file the harness caches a resolved id in, under the repository's common directory (project.ts cached).
const ID_FILE = "opencode";
// The code points a cached id may not carry: the controls below the space, and delete.
const SPACE = 0x20;
const DELETE = 0x7f;
// An origin in scp form: an optional user, the host, a colon, the path (project.ts url).
const SCP_FORM = /^([^@/:]+@)?([^/:]+):(.+)$/;
// How `git worktree list --porcelain` opens a worktree's entry.
const WORKTREE_LINE = "worktree ";

/** The files git reads its user-level configuration from under the user home, `.gitconfig` and `.config/git/config` (`GitEnv`); a live placement lays them, so the fenced harness's git reads what the derive's did. */
export const GIT_CONFIGURATION_PATHS: readonly HomePath[] = [
  { root: "userHome", path: ".gitconfig" },
  { root: "userHome", path: join(".config", "git", "config") },
];

/**
 * Where a project id is resolved: the files under `tree` (the host directory holding the workspace's files, where
 * git looks), named under `workspace` (the directory the session claims, which a digest spells), git run under
 * `userHome`, the home the harness has.
 */
export type ProjectRoots = Pick<Placement, "workspace" | "tree" | "userHome">;

// What git runs with, as the `git` slot runs it: the caller's PATH, the user home a `~` in the repository's
// configuration needs, and none of the caller's git variables (a GIT_DIR would answer for another repository).
// With no XDG_CONFIG_HOME, git reads `.config/git/config` under that home, where the launch points the variable.
type GitEnv = {
  readonly PATH: string;
  readonly HOME: string;
};

interface GitResult {
  readonly code: number;
  readonly text: string;
}

// The id the harness mints for a root: its own `Hash.fast` over the kind-prefixed value (project.ts in the vendor's core).
function digest(kind: string, value: string): string {
  return Hash.fast(`${kind}:${value}`);
}

// What git answers, or nothing where it cannot run (no git on PATH).
function git(args: readonly string[], cwd: string, env: GitEnv): GitResult | undefined {
  try {
    const result = runCollectedSync(["git", ...args], { cwd, env });

    return { code: result.code, text: result.stdout };
  } catch {
    return undefined;
  }
}

// The repository as `git rev-parse` describes it from the `.git` found up the tree (git.ts repo.discover), by the
// one reading every git directories lookup shares; none where git fails or prints other than the three paths.
function discover(cwd: string, env: GitEnv): GitDirectories | undefined {
  const result = git(GIT_DIRECTORIES_ARGS, cwd, env);
  if (result === undefined || result.code !== 0) return undefined;

  return gitDirectoriesOf(result.text, cwd);
}

function parts(host: string, name: string): string | undefined {
  const pathname = name
    .replace(/^\/+/, "")
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "");

  return host === "" || pathname === "" ? undefined : `${host.toLowerCase()}/${pathname}`;
}

// The origin as the harness normalizes it (project.ts url and parts): a URL's host and path, or the scp form's; a
// `file:` URL, a bare path, and a URL without a host or a path are none.
function normalizedUrl(input: string): string | undefined {
  if (input === "") return undefined;
  const parsed = URL.parse(input);
  if (parsed !== null) {
    return parsed.protocol === "file:" ? undefined : parts(parsed.hostname, parsed.pathname);
  }
  const scp = SCP_FORM.exec(input);

  return scp === null ? undefined : parts(scp[2] ?? "", scp[3] ?? "");
}

// The origin's id; none where no remote is named, git fails, or the URL has no host (project.ts remote).
function remoteId(repository: GitDirectories, env: GitEnv): string | undefined {
  const result = git(["remote", "get-url", "origin"], repository.top, env);
  if (result === undefined || result.code !== 0) return undefined;
  const normalized = normalizedUrl(result.text.trim());

  return normalized === undefined ? undefined : digest("git-remote", normalized);
}

function hasControl(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < SPACE || code === DELETE) return true;
  }

  return false;
}

function cachedId(repository: GitDirectories): string | undefined {
  try {
    const value = readFileSync(join(repository.common, ID_FILE), "utf8").trim();

    return value !== "" && !hasControl(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// The smallest root commit (git.ts history.rootCommits sorts them); none on an unborn HEAD or a failing git.
function rootCommit(repository: GitDirectories, env: GitEnv): string | undefined {
  const result = git(["rev-list", "--max-parents=0", "HEAD"], repository.top, env);
  if (result === undefined || result.code !== 0) return undefined;
  const roots = result.text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .toSorted();

  return roots[0];
}

// The directory whose digest names a repository with no other id: the repository's top level, placed under the
// claimed workspace as it sits under the real tree, for a repository that is its own main worktree; else the main
// worktree as git lists it (git.ts worktree.list: the first entry).
function canonical(
  repository: GitDirectories,
  tree: string,
  workspace: string,
  env: GitEnv,
): string {
  const topLevel = resolve(workspace, relative(tree, repository.top));
  if (repository.own === repository.common) return topLevel;
  const result = git(["worktree", "list", "--porcelain"], repository.top, env);
  const main =
    result?.code === 0
      ? result.text.split("\n").find((line) => line.startsWith(WORKTREE_LINE))
      : undefined;

  return main === undefined
    ? topLevel
    : resolve(repository.top, main.slice(WORKTREE_LINE.length).trim());
}

/**
 * The project id the harness resolves at the roots: under a git work tree at `tree`, sha1 over `git-remote:` and
 * the origin's normalized URL (its host lowercased, its path without leading slashes or a trailing `.git`; a local
 * path or a `file:` URL is no remote), else the id file in the repository's common directory, else the smallest
 * root commit, else sha1 over `directory:` and the repository's top level under the claimed workspace; under no
 * repository, sha1 over `directory:` and the claimed workspace. A path is resolved, and followed to its real one
 * where it exists.
 */
export function projectIdOf(roots: ProjectRoots): string {
  const env: GitEnv = { PATH: process.env.PATH ?? "", HOME: roots.userHome };
  const tree = FSUtil.resolve(roots.tree);
  const root = repositoryRoot(tree);
  const repository = root === undefined ? undefined : discover(root, env);
  if (repository === undefined) return digest("directory", FSUtil.resolve(roots.workspace));
  const id = remoteId(repository, env) ?? cachedId(repository) ?? rootCommit(repository, env);

  return (
    id ?? digest("directory", FSUtil.resolve(canonical(repository, tree, roots.workspace, env)))
  );
}
