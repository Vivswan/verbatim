// The trust root as Codex resolves it (`resolve_root` in `git-utils/src/trust.rs`): the checkout's own root where
// its `.git` is a directory, the main repository's root for a linked worktree, none for a directory outside any
// repository, none behind a `.git` file without its `gitdir:` line or a `.git` entry or gitdir that is a link. The
// lookup keys are the cwd and that root as the harness names them, the repository found in the supplied tree.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkoutTrustOf,
  projectLayerDirectories,
  trustLookup,
} from "../../../../src/harnesses/codex/config/trust.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { layRepositories, withPlacement } from "../request/helpers.ts";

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

// The project layers as the skills loader takes them (`all_layers_high_to_low`): from the project root down to the
// workspace, nearest the workspace first, a layer whose `.codex` is the harness home itself passed over.
test("projectLayerDirectories lists the layers nearest the workspace first and passes the harness home over", async () => {
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/.codex/config.toml": "",
      "workspace/sub/.codex/config.toml": "",
      "workspace/sub/deeper/.keep": "",
    },
    (laid) => {
      const sub = join(laid.workspace, "sub");
      const nested = { ...laid, workspace: sub, tree: sub };

      expect(projectLayerDirectories(nested, [".git"])).toEqual([sub, laid.workspace]);
      expect(projectLayerDirectories({ ...nested, home: join(sub, ".codex") }, [".git"])).toEqual([
        laid.workspace,
      ]);
      expect(projectLayerDirectories(laid, [".git"])).toEqual([laid.workspace]);
      // A tree shown at a claim elsewhere carries a copy of the home folder, which the harness sees apart from
      // its home, so the folder counts there and not where the tree stands at its own path.
      const homed = { ...nested, home: join(sub, ".codex") };
      expect(
        projectLayerDirectories({ ...homed, workspace: "/claimed/elsewhere" }, [".git"]),
      ).toEqual([sub, laid.workspace]);
      // A trailing separator on the tree or the home spells the same directory.
      expect(
        projectLayerDirectories({ ...homed, tree: `${sub}/`, home: `${join(sub, ".codex")}/` }, [
          ".git",
        ]),
      ).toEqual([laid.workspace]);
      expect(
        projectLayerDirectories({ ...homed, tree: `${sub}/`, workspace: "/claimed/elsewhere" }, [
          ".git",
        ]),
      ).toEqual([sub, laid.workspace]);
    },
  );
});

// A `.codex` link to the harness home itself resolves to the home in the fenced view as on this host, so the layer
// is passed over under a claim elsewhere too (`discover_project_layers` compares the canonical paths).
test("projectLayerDirectories passes over a layer whose .codex links to the harness home, under a claim or not", async () => {
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "home/skills/mine/SKILL.md": "---\nname: mine\n---\n",
    },
    (laid) => {
      symlinkSync(laid.home, join(laid.workspace, ".codex"));

      expect(projectLayerDirectories({ ...laid, workspace: "/claimed/project" }, [".git"])).toEqual(
        [],
      );
      expect(projectLayerDirectories(laid, [".git"])).toEqual([]);
    },
  );
});

// The workspace is bound at the claim: a `.codex` link whose target stands under the claim alone resolves there for
// the binary, so the layer counts under the claim and not where the tree stands at its own path.
test("projectLayerDirectories follows a layer link to a target under the claim, which stands nowhere on this host", async () => {
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/local/.keep": "" },
    (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));

      expect(projectLayerDirectories({ ...laid, workspace: "/claimed/project" }, [".git"])).toEqual(
        [laid.workspace],
      );
      expect(projectLayerDirectories(laid, [".git"])).toEqual([]);
    },
  );
});

// Where the tree stands at its own path spelled through a link, the harness canonicalizes the folder to the link's
// target (`dunce::canonicalize` on both sides of the comparison), so a home named by its real path is the folder.
test("projectLayerDirectories passes over the harness home where the tree's spelling reaches it through a link", async () => {
  await withPlacement({ "workspace/.codex/config.toml": "" }, (laid) => {
    const link = join(dirname(laid.workspace), "link");
    symlinkSync(laid.workspace, link);
    const spelled = { ...laid, workspace: link, tree: link };

    expect(projectLayerDirectories(spelled, [".git"])).toEqual([link]);
    expect(
      projectLayerDirectories({ ...spelled, home: join(laid.workspace, ".codex") }, [".git"]),
    ).toEqual([]);
  });
});

// `discover_project_layers` passes a folder over by its spelling as well as by its canonical path: a home named
// by the claimed `.codex` path is the folder even where the folder links elsewhere under the claim.
test("projectLayerDirectories passes over a layer whose claimed .codex path is the harness home's, a link or not", async () => {
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/local/.keep": "" },
    (laid) => {
      symlinkSync("local", join(laid.workspace, ".codex"));
      const claimed = { ...laid, workspace: "/claimed/project" };

      expect(projectLayerDirectories(claimed, [".git"])).toEqual([laid.workspace]);
      expect(
        projectLayerDirectories({ ...claimed, home: "/claimed/project/.codex" }, [".git"]),
      ).toEqual([]);
    },
  );
});

// The home is canonicalized as the kernel walks it: a `..` after a link inside the home's spelling steps out of
// the link's target, which a lexical resolution would not, so a folder linking to the home's real directory is
// the home.
test("projectLayerDirectories passes over the harness home spelled through a link and a .. after it", async () => {
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "deep/child/.keep": "",
      "deep/home/skills/example/SKILL.md": "---\nname: example\n---\n",
    },
    (laid) => {
      const root = dirname(laid.workspace);
      // The link texts as written, never joined: `join` would fold the `..` away.
      symlinkSync("deep/child", join(root, "jump"));
      symlinkSync("jump/../home", join(root, "alias"));
      symlinkSync("../deep/home", join(laid.workspace, ".codex"));

      expect(projectLayerDirectories(laid, [".git"])).toEqual([laid.workspace]);
      expect(projectLayerDirectories({ ...laid, home: join(root, "alias") }, [".git"])).toEqual([]);
    },
  );
});

// `discover_project_layers` keeps a directory its metadata lookup reached alone: a `.codex` linking into a
// directory this user cannot search is no layer. Pinned where this user is not root, whom no mode refuses; the
// mode is restored before the placement is removed.
test("projectLayerDirectories passes over a layer whose .codex links into a directory this user cannot search", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/private/layer/.keep": "" },
    (laid) => {
      symlinkSync("private/layer", join(laid.workspace, ".codex"));
      const closed = join(laid.workspace, "private");

      expect(projectLayerDirectories(laid, [".git"])).toEqual([laid.workspace]);
      chmodSync(closed, 0);
      try {
        expect(projectLayerDirectories(laid, [".git"])).toEqual([]);
      } finally {
        chmodSync(closed, 0o755);
      }
    },
  );
});
