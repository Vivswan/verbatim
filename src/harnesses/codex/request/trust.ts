// The project trust root as Codex resolves it (`resolve_root` in `git-utils/src/trust.rs`) and the paths it looks
// the active project up by (`get_active_project`): the cwd and the trust root, as the harness names them; a linked
// worktree's root is its main repository's. The repository is discovered from the supplied tree, whose files the
// harness has at the workspace, and every path git metadata names is read in the harness's coordinates.
import { existsSync, lstatSync, readFileSync, realpathSync, type Stats, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { repositoryDirectories, within } from "../../../shared/fs.ts";
import { claimedPath, type Placement } from "../../contract/records.ts";

// The most a `.git` file, a worktree's `gitdir` or `commondir` may hold for the trust root walk to read it
// (`MAX_GIT_METADATA_FILE_BYTES` in `git-utils/src/trust.rs`).
const GIT_METADATA_BYTES = 64 * 1024;

// The line a `.git` file must open with for the walk to follow it (`read_gitdir_file`: `strip_prefix`, any other text
// leaving no root).
const GITDIR_PREFIX = "gitdir:";

// A path with its symlinks resolved, nothing when it cannot be resolved (the walk passes such a directory over).
export function resolvedPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

// What a path is on this host without following a link at it; nothing where there is nothing.
function entryOf(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

// A path as the harness names it, laid on this host: one under the workspace is under the tree, any other as it is
// (the homes are laid apart from the tree and named by their own paths).
function laidPath(placement: Placement, named: string): string {
  const { tree, workspace } = placement;

  return within(workspace, named) ? join(tree, relative(workspace, named)) : named;
}

// A git metadata file read as the walk reads it (`read_metadata_file`): a regular file, no link, under the size cap.
function gitMetadata(path: string): string | undefined {
  const entry = entryOf(path);
  if (entry === undefined || !entry.isFile() || entry.size > GIT_METADATA_BYTES) return undefined;

  return readFileSync(path, "utf8").trim();
}

// A path git metadata names, resolved beside the file that names it in the harness's coordinates (a relative
// target walks from the claimed path, never from the laid tree's place on this host) and laid where that falls.
function namedBeside(placement: Placement, file: string, target: string): string {
  return laidPath(placement, resolve(dirname(claimedPath(placement, file)), target));
}

// The directory a `.git` file names (`read_gitdir_file`): its text opens with `gitdir:`, the rest, trimmed and not
// empty, resolved beside the file; nothing for any other text.
function gitDirOf(placement: Placement, dotGit: string): string | undefined {
  const text = gitMetadata(dotGit);
  if (text === undefined || !text.startsWith(GITDIR_PREFIX)) return undefined;

  const target = text.slice(GITDIR_PREFIX.length).trim();

  return target === "" ? undefined : namedBeside(placement, dotGit, target);
}

// Whether `path` is a directory, a link to one included, as the harness's metadata read tells a directory.
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// The nearest ancestor of the tree holding a `.git` that is not a directory, or a directory with a `HEAD`, as the
// walk settles on one (a `.git` directory without `HEAD` is passed over); a laid tree's ancestors on this host are
// not the fence's, so above the tree the walk goes on only where the tree is the workspace itself.
function checkoutOf(placement: Placement): string | undefined {
  const { tree, workspace } = placement;
  const start = isDirectory(tree) ? tree : dirname(tree);
  for (let base = start; ; ) {
    const candidate = repositoryDirectories(base)[0];
    if (candidate === undefined || !existsSync(join(candidate, ".git"))) return undefined;
    if (!within(tree, candidate) && tree !== workspace) return undefined;

    const dotGit = join(candidate, ".git");
    if (!isDirectory(dotGit) || existsSync(join(dotGit, "HEAD"))) return candidate;
    if (dirname(candidate) === candidate) return undefined;
    base = dirname(candidate);
  }
}

// The main repository root a linked worktree's checkout belongs to: the `.git` file's gitdir, a directory and no
// link, under `<common>/worktrees/<name>`, whose own `gitdir` names this checkout and whose `commondir` names the
// common directory, which the main root's `.git` owns; nothing where any link in that chain is missing or points
// elsewhere, so a substituted `.git` never turns an unrelated checkout into the registered one.
function mainRootOf(placement: Placement, checkout: string): string | undefined {
  const gitDir = gitDirOf(placement, join(checkout, ".git"));
  const canonical = gitDir === undefined ? undefined : resolvedPath(gitDir);
  if (gitDir === undefined || canonical === undefined || !entryOf(gitDir)?.isDirectory()) {
    return undefined;
  }

  const worktrees = dirname(canonical);
  if (basename(worktrees) !== "worktrees") return undefined;

  const common = dirname(worktrees);
  const registered = gitMetadata(join(canonical, "gitdir"));
  const commondir = gitMetadata(join(canonical, "commondir"));
  if (!registered || !commondir) return undefined;

  const worktreeDotGit = namedBeside(placement, join(canonical, "gitdir"), registered);
  if (basename(worktreeDotGit) !== ".git") return undefined;
  if (resolvedPath(dirname(worktreeDotGit)) !== resolvedPath(checkout)) return undefined;
  if (resolvedPath(namedBeside(placement, join(canonical, "commondir"), commondir)) !== common) {
    return undefined;
  }

  const mainRoot = dirname(dirname(dirname(gitDir)));
  const mainDotGit = join(mainRoot, ".git");
  const mainGitDir = entryOf(mainDotGit)?.isDirectory()
    ? mainDotGit
    : gitDirOf(placement, mainDotGit);

  return mainGitDir !== undefined && resolvedPath(mainGitDir) === common ? mainRoot : undefined;
}

// The repository root Codex trusts by (`resolve_root`): the checkout's own root where its `.git` is a directory (a
// link to one included, as the directory check follows links), the main repository root where it is a regular
// file the walk follows; a `.git` file that is a link, or any other entry, is no root at all.
function trustRoot(placement: Placement): string | undefined {
  const checkout = checkoutOf(placement);
  if (checkout === undefined) return undefined;

  const dotGit = join(checkout, ".git");
  if (isDirectory(dotGit)) return checkout;

  return entryOf(dotGit)?.isFile() ? mainRootOf(placement, checkout) : undefined;
}

/**
 * The paths Codex looks the active project up by (`get_active_project`): the cwd, then the trust root, each as the
 * harness names it. Codex tries the canonical spelling of each as well, which is the given one under the fence,
 * where the tree sits at the claimed path with no link in it.
 */
export function trustLookup(placement: Placement): string[] {
  const root = trustRoot(placement);

  return [
    ...new Set([
      placement.workspace,
      ...(root === undefined ? [] : [claimedPath(placement, root)]),
    ]),
  ];
}
