// The project id 2.7.0 resolves for a directory (packages/core/src/project.ts resolve, gitDiscover and hgDiscover, git.ts):
// the session row's project_id and the request's x-opencode-project header carry it, so the writer and the derive spell
// it by one rule. The remote's id and the cached id are the harness's own exports (remoteID and cachedID), so a
// mixed-case path hashes as the harness hashes it. git runs as the harness runs it, without the network: the
// configured origin is read as text.
import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cachedID, remoteID } from "@opencode/core/project";
import { FSUtil } from "@opencode/util/fs-util";
import { Hash } from "@opencode/util/hash";
import { any } from "empathic/find";
import { compact } from "es-toolkit";
import { min } from "es-toolkit/compat";
import {
  GIT_DIRECTORIES_ARGS,
  type GitDirectories,
  gitDirectoriesOf,
  runCollectedSync,
} from "../../../sandbox/process/util.ts";
import type { HomePath, Placement } from "../../contract/records/records.ts";

// The file the harness caches a resolved id in, under the repository's common directory, or under `.hg` (project.ts
// cached).
const ID_FILE = "opencode";

// The stores a project root is found by, in the harness's order (project.ts resolve, fs.up over both).
const GIT_STORE = ".git";
const HG_STORE = ".hg";

// How Mercurial names the root changeset, as the harness asks it (project.ts hgRoot).
const HG_ROOT_ARGS = ["log", "-r", "roots(all())", "-T", "{node}\n"];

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

/** The version control a project root stands under, as the harness tells it (project.ts resolve): the nearest `.git` or `.hg` up from the tree, `.git` first where one directory holds both. */
export interface VcsRoot {
  readonly root: string;
  readonly vcs: "git" | "hg";
}

/**
 * The root the harness resolves a project at, by the one rule the derive's git line and the writer's project id
 * share: the nearest directory holding `.git` or `.hg`; none under neither.
 */
export function vcsRootOf(tree: string): VcsRoot | undefined {
  const found = any([GIT_STORE, HG_STORE], { cwd: tree });
  if (found === undefined) return undefined;

  return { root: dirname(found), vcs: basename(found) === GIT_STORE ? "git" : "hg" };
}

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

// The id of a directory with no other id: the harness's own `Hash.fast` over `directory:` and the real path
// (project.ts in the vendor's core).
function directoryId(path: string): string {
  return Hash.fast(`directory:${FSUtil.resolve(path)}`);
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

// The origin's id as the harness mints it (remoteID); none where no remote is named, git fails, or the URL is a
// `file:` one, a bare path, or has no host or path.
function remoteId(repository: GitDirectories, env: GitEnv): string | undefined {
  const result = git(["remote", "get-url", "origin"], repository.top, env);
  if (result === undefined || result.code !== 0) return undefined;

  return remoteID(result.text);
}

// The id cached under a store, the repository's common directory or `.hg`, as the harness reads it (cachedID): none
// without the file, empty, or with a control character.
function cachedIdIn(store: string): string | undefined {
  try {
    return cachedID(readFileSync(join(store, ID_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

// The smallest of the nodes a command prints one per line, as the harness picks a root commit or an hg root
// (git.ts history.rootCommits, project.ts hgRoot): trimmed, blanks dropped, the smallest as strings compare, none
// from an empty print.
function smallestOf(printed: string): string | undefined {
  return min(compact(printed.split("\n").map((line) => line.trim())));
}

// The smallest root commit (git.ts history.rootCommits sorts them); none on an unborn HEAD or a failing git.
function rootCommit(repository: GitDirectories, env: GitEnv): string | undefined {
  const result = git(["rev-list", "--max-parents=0", "HEAD"], repository.top, env);
  if (result === undefined || result.code !== 0) return undefined;
  return smallestOf(result.text);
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

// Mercurial's root changeset, as the harness reads it (project.ts hgRoot, HGPLAIN set); none where hg is not on PATH,
// fails, or prints nothing.
function hgRoot(root: string, env: GitEnv): string | undefined {
  try {
    const result = runCollectedSync(["hg", ...HG_ROOT_ARGS], {
      cwd: root,
      env: { ...env, HGPLAIN: "1" },
    });
    return result.code === 0 ? smallestOf(result.stdout) : undefined;
  } catch {
    return undefined;
  }
}

// The project id under `.hg` (project.ts hgDiscover): the id cached in the store first, else the root changeset,
// else sha1 over `directory:` and the root under the claimed workspace.
function hgProjectId(root: string, tree: string, workspace: string, env: GitEnv): string {
  return (
    cachedIdIn(join(root, HG_STORE)) ??
    hgRoot(root, env) ??
    directoryId(resolve(workspace, relative(tree, root)))
  );
}

/**
 * The project id the harness resolves at the roots, by the store the tree sits in, the first source that answers:
 *
 *   `.hg`, the nearest of its two stores  -> the cached id, else the root changeset, else the root's directory digest
 *   a git work tree at `tree`             -> the remote id below, else the id file in its common directory, else its
 *                                            smallest root commit, else the directory digest of its top level
 *   no repository                         -> the directory digest of the claimed workspace
 *
 * A directory digest is sha1 over `directory:` and the path; a repository's top level is placed under the claimed
 * workspace as it sits under the tree, and a linked worktree takes the main worktree's. A path is resolved, and
 * followed to its real one where it exists.
 *
 * The remote id is the origin's as the harness's remoteID mints it: sha1 over `git-remote:` and the URL normalized,
 * the host lowercased, the path too on its case-insensitive hosts (github.com, gitlab.com, bitbucket.org and the
 * Azure hosts) and kept elsewhere, no leading slashes and no trailing `.git`. A local path or a `file:` URL is no
 * remote.
 */
export function projectIdOf(roots: ProjectRoots): string {
  const env: GitEnv = { PATH: process.env.PATH ?? "", HOME: roots.userHome };
  const tree = FSUtil.resolve(roots.tree);
  const found = vcsRootOf(tree);
  if (found?.vcs === "hg") return hgProjectId(found.root, tree, roots.workspace, env);
  const repository = found === undefined ? undefined : discover(found.root, env);
  if (repository === undefined) return directoryId(roots.workspace);
  const id =
    remoteId(repository, env) ?? cachedIdIn(repository.common) ?? rootCommit(repository, env);

  return id ?? directoryId(canonical(repository, tree, roots.workspace, env));
}
