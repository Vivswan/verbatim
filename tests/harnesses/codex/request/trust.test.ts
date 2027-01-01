// The trust root as Codex resolves it (`resolve_root` in `git-utils/src/trust.rs`): the checkout's own root where
// its `.git` is a directory, the main repository's root for a linked worktree, none for a directory outside any
// repository, none behind a `.git` file without its `gitdir:` line or a `.git` entry or gitdir that is a link. The
// lookup keys are the cwd and that root as the harness names them, the repository found in the supplied tree.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutTrustOf, trustLookup } from "../../../../src/harnesses/codex/request/trust.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { layRepositories, withPlacement } from "./helpers.ts";

setDefaultTimeout(STORE_CAP);

// The lookup keys of a placement, its checkout trust read as a derive reads it once.
function lookup(placement: Placement): string[] {
  return trustLookup(placement, checkoutTrustOf(placement));
}

// A worktree registration under `main` for `checkout`, sound on its own: `gitdir` names the checkout's `.git`,
// `commondir` the common directory. Returns the registration's directory.
function registered(main: string, name: string, checkout: string): string {
  const gitDir = join(main, ".git", "worktrees", name);
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(checkout, { recursive: true });
  writeFileSync(join(gitDir, "gitdir"), `${join(checkout, ".git")}\n`);
  writeFileSync(join(gitDir, "commondir"), "../..\n");

  return gitDir;
}

test("the lookup keys are the cwd and the trust root: the checkout for a repository, the main repository for a linked worktree, the cwd alone outside any, a .git directory without HEAD passed over", async () => {
  await withPlacement({}, (laid) => {
    const here = (tree: string): Placement => ({ ...laid, tree, workspace: tree });
    const worktree = join(laid.userHome, "wt");
    const main = layRepositories(laid.userHome, worktree);
    const nested = join(main, "src");
    mkdirSync(nested);

    expect(lookup(here(nested))).toEqual([nested, main]);
    expect(lookup(here(worktree))).toEqual([worktree, main]);
    expect(lookup(here(main))).toEqual([main]);
    expect(lookup(laid)).toEqual([laid.workspace]);

    // A `.git` directory with no HEAD is no repository; the walk goes on to the one above.
    const inner = join(main, "vendor");
    mkdirSync(join(inner, ".git"), { recursive: true });
    expect(lookup(here(inner))).toEqual([inner, main]);

    // A worktree whose gitdir names another checkout is nobody's main repository.
    writeFileSync(
      join(main, ".git", "worktrees", "wt", "gitdir"),
      `${join(laid.userHome, "other", ".git")}\n`,
    );
    expect(lookup(here(worktree))).toEqual([worktree]);
  });
});

// `read_gitdir_file` strips the `gitdir:` prefix or gives up, and the walk refuses a `.git` file that is a link and
// a gitdir that is one (`is_symlink` on each), so a substituted entry never borrows another checkout's root; the
// directory check follows links, so a `.git` directory reached through one is a root. Each case's registration is
// sound, so the one named reason alone rejects it, as the accepted twin shows.
test("a .git file without the gitdir: prefix and a gitdir that is a link each resolve to no root where the same layout otherwise does; a .git directory reached through a link is a root", async () => {
  await withPlacement({}, (laid) => {
    const here = (tree: string): Placement => ({ ...laid, tree, workspace: tree });
    const main = layRepositories(laid.userHome, join(laid.userHome, "wt"));

    const bare = join(laid.userHome, "bare");
    const bareDir = registered(main, "bare", bare);
    writeFileSync(join(bare, ".git"), `gitdir: ${bareDir}\n`);
    expect(lookup(here(bare))).toEqual([bare, main]);
    writeFileSync(join(bare, ".git"), `${bareDir}\n`);
    expect(lookup(here(bare))).toEqual([bare]);

    // A nested cwd keys the checkout behind a `.git` directory, reached directly or through a link.
    const nested = join(main, "src");
    mkdirSync(nested);
    expect(lookup(here(nested))).toEqual([nested, main]);
    const linked = join(laid.userHome, "linked");
    const linkedNested = join(linked, "src");
    mkdirSync(linkedNested, { recursive: true });
    symlinkSync(join(main, ".git"), join(linked, ".git"));
    expect(lookup(here(linkedNested))).toEqual([linkedNested, linked]);
    // A `.git` file reached through a link is none.
    const fileLinked = join(laid.userHome, "file-linked");
    const fileDir = registered(main, "file-linked", fileLinked);
    writeFileSync(join(laid.userHome, "pointer"), `gitdir: ${fileDir}\n`);
    symlinkSync(join(laid.userHome, "pointer"), join(fileLinked, ".git"));
    expect(lookup(here(fileLinked))).toEqual([fileLinked]);

    const via = join(laid.userHome, "via");
    const viaDir = registered(main, "via", via);
    const viaLink = join(laid.userHome, "via-link");
    symlinkSync(viaDir, viaLink);
    writeFileSync(join(via, ".git"), `gitdir: ${viaDir}\n`);
    expect(lookup(here(via))).toEqual([via, main]);
    writeFileSync(join(via, ".git"), `gitdir: ${viaLink}\n`);
    expect(lookup(here(via))).toEqual([via]);
  });
});

// A derive names the tree's files under the workspace: the repository is found in the tree, a laid tree's ancestors
// on this host counting for nothing (the fence lays the tree alone), and the paths git metadata names are read as
// the harness names them, a relative target walking from the claimed file.
test("in a laid tree the root is found within the tree and named under the workspace, a worktree's registration and a relative gitdir read in the harness's coordinates", async () => {
  await withPlacement({}, (laid) => {
    const worktree = join(laid.userHome, "wt");
    const main = layRepositories(laid.userHome, worktree);
    const nested = join(main, "src");
    mkdirSync(nested);

    // The main repository above the laid tree is not the fence's.
    expect(lookup({ ...laid, tree: nested, workspace: "/home/example/project" })).toEqual([
      "/home/example/project",
    ]);
    // The tree is the worktree, named `/home/example/wt`, which its registration names back.
    writeFileSync(join(main, ".git", "worktrees", "wt", "gitdir"), "/home/example/wt/.git\n");
    expect(lookup({ ...laid, tree: worktree, workspace: "/home/example/wt" })).toEqual([
      "/home/example/wt",
      main,
    ]);
    // Read on this host instead, the registration names a checkout that is not this one.
    expect(lookup({ ...laid, tree: worktree, workspace: worktree })).toEqual([worktree]);
    // A relative gitdir target walks from the claimed `.git`: on this host it reaches the main repository beside
    // the worktree; in a laid tree the claimed sibling is not laid, never the tree's host sibling.
    const relative = join(laid.userHome, "rel");
    registered(main, "rel", relative);
    writeFileSync(join(relative, ".git"), "gitdir: ../main/.git/worktrees/rel\n");
    expect(lookup({ ...laid, tree: relative, workspace: relative })).toEqual([relative, main]);
    expect(lookup({ ...laid, tree: relative, workspace: "/home/example/rel" })).toEqual([
      "/home/example/rel",
    ]);
    // A `.git` directory in the tree itself roots the workspace.
    mkdirSync(join(laid.tree, ".git"));
    writeFileSync(join(laid.tree, ".git", "HEAD"), "ref: refs/heads/main\n");
    expect(lookup({ ...laid, workspace: "/home/example/project" })).toEqual([
      "/home/example/project",
    ]);
  });
});
