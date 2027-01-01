// The project the live run's writer falls back on where the derive's table refuses the repository's state: the
// readings the harness's own resolve makes (project.ts gitDiscover at 2.7.0), asked of this host's git at the tree
// as the harness asks them at its working directory, since the live run reads the repository with git itself; the
// id then follows the session module's one rule. The derive never reads through here: its project is the
// discovery's, held to the repository layer's reading (GAPS git-modelled).
import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { cachedID } from "@opencode/core/project";
import { FSUtil } from "@opencode/util/fs-util";
import { any } from "empathic/find";
import type { ViewRoots } from "../../contract/placement/view.ts";
import { commandResult, type HostCommand, type ProjectRoot } from "../discovery/discovery.ts";
import { printed, projectIdOf } from "../session/project.ts";

const ID_FILE = "opencode";
const GIT_STORE = ".git";
const HG_STORE = ".hg";
const WORKTREE_LINE = "worktree ";
// The one git reading of a tree's directories (git.ts repo.discover): git's own directory, the common one, the top.
const DIRECTORIES_ARGS = ["rev-parse", "--git-dir", "--git-common-dir", "--show-toplevel"];

interface GitDirectories {
  readonly own: string;
  readonly common: string;
  readonly top: string;
}

type GitEnv = HostCommand["env"];

// The repository as `git rev-parse` describes it at `cwd` (git.ts repo.discover): git's own directory, the common
// one and the top level, each resolved against `cwd`, read from what git prints whatever its exit (a bare `.git`
// prints the two directories and exits 128, and the harness takes the directory itself as the work tree); nothing
// where git cannot run or prints no directory.
function discover(cwd: string, env: GitEnv): GitDirectories | undefined {
  const result = commandResult(["git", ...DIRECTORIES_ARGS], { cwd, env });
  if (result === undefined) return undefined;
  const [own, common, top] = result.stdout.split(/\r?\n/);
  if (own === undefined || own === "" || common === undefined || common === "") return undefined;

  return {
    own: resolve(cwd, own),
    common: resolve(cwd, common),
    top: top === undefined || top === "" ? cwd : resolve(cwd, top),
  };
}

function cachedIdIn(store: string): string | undefined {
  try {
    return cachedID(readFileSync(join(store, ID_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

// The main work tree's path for a linked one (git.ts worktree.list: the first entry), else the top.
function canonical(repository: GitDirectories, env: GitEnv): string {
  if (repository.own === repository.common) return repository.top;
  const listed = printed(["git", "worktree", "list", "--porcelain"], { cwd: repository.top, env });
  const main = listed?.split("\n").find((line) => line.startsWith(WORKTREE_LINE));

  return main === undefined
    ? repository.top
    : resolve(repository.top, main.slice(WORKTREE_LINE.length).trim());
}

/**
 * The project the harness's own resolve would place `roots` in, read with this host's git at the tree: under a git
 * work tree, its top and main work tree placed under the claimed workspace, the id cached under the common
 * directory, the origin as git prints it, and the command pinned to the top; under `.hg`, the root placed the same
 * way and the id cached in it; under neither, the workspace itself. The id follows by the one rule (`projectIdOf`).
 */
function hostProject(roots: ViewRoots): ProjectRoot {
  const env: GitEnv = { PATH: process.env.PATH ?? "", HOME: roots.userHome };
  const tree = FSUtil.resolve(roots.tree);
  const placed = (path: string): string => resolve(roots.workspace, relative(tree, path));
  const found = any([GIT_STORE, HG_STORE], { cwd: tree });
  if (found === undefined) return { root: resolve(roots.workspace), vcs: undefined };
  const root = dirname(found);
  if (basename(found) === HG_STORE) {
    return {
      root: placed(root),
      vcs: "hg",
      hg: { cached: cachedIdIn(found), command: { cwd: root, env } },
    };
  }
  const repository = discover(root, env);
  if (repository === undefined) return { root: resolve(roots.workspace), vcs: undefined };
  const commands = { cwd: repository.top, env };
  const origin = printed(["git", "remote", "get-url", "origin"], commands)?.trim();

  return {
    root: placed(repository.top),
    vcs: "git",
    git: {
      top: placed(repository.top),
      main: placed(canonical(repository, env)),
      cached: cachedIdIn(repository.common),
      origin: origin === undefined || origin === "" ? undefined : origin,
      commands,
    },
  };
}

/** The project id the harness's own resolve would give `roots` read with this host's git at the tree (`hostProject`, `projectIdOf`). The live run's writer alone reads it, where the derive's table refuses the state. */
export function hostProjectId(roots: ViewRoots): string {
  return projectIdOf(hostProject(roots));
}
