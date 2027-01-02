import { expect, setDefaultTimeout, test } from "bun:test";
import { Buffer } from "node:buffer";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { attempt } from "es-toolkit";
import {
  checkoutTrustOf,
  projectLayerDirectories,
  trustLookup,
} from "../../../../src/harnesses/codex/config/trust.ts";
import { deriveRequest } from "../../../../src/harnesses/codex/request/derive.ts";
import {
  type ExternalRun,
  ExternalRunError,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { PROFILE } from "../harness/fixtures.ts";
import {
  GO_ON,
  inputOf,
  layRepositories,
  NAMED,
  stepless,
  withPlacement,
} from "../request/helpers.ts";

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

// A layer reached through a link whose target stands under the claim alone is read through that placement, as
// Codex reads the discovered path, where the host path dangles and would read as an empty layer: a trusted one
// whose file is not TOML stops the derive, the file named by the directory's `.codex` as Codex spells it
// (`dot_codex_abs`, config/src/loader/mod.rs), never by the link's target.
test("a trusted layer linked to a target under the claim is read through the claim: a file there that is not TOML refuses", async () => {
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/local/config.toml": "[broken\n" },
    (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));
      writeFileSync(
        join(laid.home, "config.toml"),
        'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n',
      );
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)).toThrow(
        /^\/claimed\/project\/\.codex\/config\.toml(:\d+:\d+)? is not TOML/,
      );
    },
  );
});

// Codex opens a layer's file by its complete name and follows a link at the file as at the folder
// (`read_file_text`, file-system/src/lib.rs): a config.toml or hooks.json that links to a target standing under the
// claim alone is read there, where the host path dangles and would read as an absent file.
test("a layer's config.toml or hooks.json that links to a target under the claim is read through the claim", async () => {
  const trusting =
    'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n';
  await withPlacement(
    { "workspace/.git/HEAD": "ref: refs/heads/main\n", "workspace/broken.toml": "[broken\n" },
    (laid) => {
      mkdirSync(join(laid.workspace, ".codex"));
      symlinkSync("/claimed/project/broken.toml", join(laid.workspace, ".codex", "config.toml"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)).toThrow(
        /^\/claimed\/project\/\.codex\/config\.toml(:\d+:\d+)? is not TOML/,
      );
    },
  );
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/hooks.json": JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    },
    (laid) => {
      mkdirSync(join(laid.workspace, ".codex"));
      symlinkSync("/claimed/project/hooks.json", join(laid.workspace, ".codex", "hooks.json"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };

      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)),
      ).toMatchObject({
        kind: "hook",
        file: "/claimed/project/.codex/hooks.json",
        key: "hooks.UserPromptSubmit",
      });
    },
  );
  // The walk's outcome holds: a link leaving the claim dangles there whatever its host spelling reaches (a
  // malformed config.toml and a hooks file beside the tree on this host are never read), and a link to a directory
  // standing under the claim alone stops Codex, which opens no directory as a file.
  await withPlacement(
    {
      "workspace/.git/HEAD": "ref: refs/heads/main\n",
      "workspace/local/.keep": "",
      "workspace/dir/.keep": "",
      "config.toml": "[broken\n",
      "hooks.json": JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    },
    (laid) => {
      symlinkSync("/claimed/project/local", join(laid.workspace, ".codex"));
      symlinkSync(join("..", "..", "config.toml"), join(laid.workspace, "local", "config.toml"));
      symlinkSync(join("..", "..", "hooks.json"), join(laid.workspace, "local", "hooks.json"));
      writeFileSync(join(laid.home, "config.toml"), trusting);
      const placement = { ...laid, workspace: "/claimed/project" };
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);

      expect(() => derive()).not.toThrow();
      rmSync(join(laid.workspace, "local", "config.toml"));
      symlinkSync("/claimed/project/dir", join(laid.workspace, "local", "config.toml"));
      expect(() => derive()).toThrow(
        "/claimed/project/.codex/config.toml cannot be read (EISDIR), which stops Codex before any turn",
      );
      // A file that is not regular stops Codex too (`open_regular_file`).
      rmSync(join(laid.workspace, "local", "config.toml"));
      symlinkSync("/dev/null", join(laid.workspace, "local", "config.toml"));
      expect(() => derive()).toThrow(
        "/claimed/project/.codex/config.toml cannot be read (not a regular file), which stops Codex before any turn",
      );
      // A hooks file that is not regular is none (`discovery.rs` reads a regular file alone): a FIFO with no
      // writer is passed over where opening it would wait forever.
      rmSync(join(laid.workspace, "local", "config.toml"));
      rmSync(join(laid.workspace, "local", "hooks.json"));
      const fifo = join(laid.workspace, "fifo");
      expect(Bun.spawnSync(["mkfifo", fifo]).exitCode).toBe(0);
      symlinkSync("/claimed/project/fifo", join(laid.workspace, "local", "hooks.json"));
      expect(() => derive()).not.toThrow();
    },
  );
});

// The hooks discovery passes a metadata or read failure over (`discovery.rs`): a trusted layer's hooks.json that
// links into a directory this user cannot search is none, where the file behind it would fire. Pinned where this
// user is not root, whom no mode refuses; the mode is restored before the placement is removed.
test("a trusted layer's hooks.json linking into a directory this user cannot search is none", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const closed = join(placement.tree, "closed");
    mkdirSync(closed);
    writeFileSync(
      join(closed, "hooks.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    );
    mkdirSync(join(placement.tree, ".codex"));
    symlinkSync("../closed/hooks.json", join(placement.tree, ".codex", "hooks.json"));
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "trusted"\n`,
    );
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    expect(refusedRun(derive)).toMatchObject({ kind: "hook", key: "hooks.UserPromptSubmit" });

    chmodSync(closed, 0);
    try {
      expect(() => derive()).not.toThrow();
    } finally {
      chmodSync(closed, 0o755);
    }
  });
});

// The loader raises a layer's config.toml it cannot read whatever the trust (`read_file_text`: `NotFound` alone is
// an empty layer), so the derive refuses by its path; the control reads the same file for its run table. Pinned
// where this user is not root, whom no mode refuses; the mode is restored before the placement is removed.
test("a layer's config.toml this user cannot read refuses by its path, trusted or not, where the readable file refuses by its run table", async () => {
  if (process.getuid?.() === 0) return;
  await withPlacement(
    {
      "workspace/AGENTS.md": "# Example project\n",
      "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n',
    },
    (placement) => {
      const layerFile = join(placement.tree, ".codex", "config.toml");
      const trust = (level: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "${level}"\n`,
        );
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);

      trust("trusted");
      expect(refusedRun(derive)).toMatchObject({
        kind: "server",
        file: layerFile,
        key: "mcp_servers",
      });
      chmodSync(layerFile, 0);
      try {
        expect(() => derive()).toThrow(`${layerFile} cannot be read (EACCES)`);
        trust("untrusted");
        expect(() => derive()).toThrow(`${layerFile} cannot be read (EACCES)`);
      } finally {
        chmodSync(layerFile, 0o644);
      }
      expect(() => derive()).not.toThrow();
    },
  );
});

/** The run a derive refuses with, as ExternalRunError; a derive that does not refuse fails here. */
function refusedRun(derive: () => unknown): ExternalRun {
  const [refused] = attempt(derive);
  expect(refused).toBeInstanceOf(ExternalRunError);

  return (refused as ExternalRunError).run;
}

// The derive starts nothing outside the process (GAPS request-settings): a run table in the home's config.toml
// refuses as ExternalRunError naming the file and key and pointing at --live, where the launcher forwards the key
// and Codex starts it; the workspace's .codex/config.toml, the one project layer the fence holds, which 0.180.0
// loads where the projects table trusts the workspace or the checkout root (decision_for_dir, an entry without a
// level deciding nothing), refuses the same way, while an unmarked or untrusted layer is disabled on both sides,
// and the control derives with the AGENTS.md quoted. A trusted marker root above a tree read in place is the
// project root: its own layer is read first, and its entry trusts the workspace's layer below. A layer file that
// cannot be read stops Codex whatever the trust; a missing one is an empty layer.
test("a run table refuses as ExternalRunError from the home's config.toml and from a layer trusted by its directory, the checkout root or a marker root above the tree read in place; an untrusted layer and one without a run table derive", async () => {
  const layer = '[mcp_servers.docs]\ncommand = "docs-server"\n';
  await withPlacement(
    {
      "workspace/AGENTS.md": "# Example project\n\nAnswer briefly.\n",
      "workspace/.codex/config.toml": layer,
    },
    (placement) => {
      const home = join(placement.home, "config.toml");
      const layerFile = join(placement.tree, ".codex", "config.toml");
      const project = (key: string, level?: string): string =>
        `[projects.${JSON.stringify(key)}]\n${level === undefined ? "" : `trust_level = "${level}"\n`}`;
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
      const quoted = (): string => JSON.stringify(inputOf(derive()));
      const configure = (...lines: string[]): void =>
        writeFileSync(home, ["model_auto_compact_token_limit = 1000000", ...lines, ""].join("\n"));
      const runOf = (): ExternalRun => refusedRun(derive);

      expect(quoted()).toContain("Answer briefly.");
      configure('[plugins."example@local"]\nenabled = false');
      expect(runOf()).toMatchObject({ kind: "plug-in", file: home, key: "plugins" });
      configure(project(placement.workspace, "untrusted"));
      expect(() => derive()).not.toThrow();

      configure(project(placement.workspace, "trusted"));
      const [refused] = attempt(derive);
      expect(refused).toBeInstanceOf(ExternalRunError);
      expect((refused as Error).message).toBe(
        `${join(placement.workspace, ".codex", "config.toml")} sets mcp_servers, a table of MCP servers, ` +
          "each enabled one adding its namespace to the deferred tool namespaces after a handshake (measured: a <tools> block adding mcp__<name>), " +
          "its transport shape (mcp_types.rs) not encoded here; the derive starts no MCP server outside the process (GAPS request-settings); run with --live, which leaves it to the harness",
      );
      writeFileSync(layerFile, "# a layer naming no run\n");
      expect(quoted()).toContain("Answer briefly.");

      // A trusted `.hg` root above the tree read in place, with a layer of its own, its entry trusting the
      // workspace's layer under a level-less entry of its own: the two layers merge before the run tables are
      // judged, so the check's order names the first (`hooks` before `plugins`), each by the file that set it.
      const root = dirname(placement.tree);
      const rootFile = join(root, ".codex", "config.toml");
      mkdirSync(join(root, ".hg"), { recursive: true });
      mkdirSync(join(root, ".codex"), { recursive: true });
      writeFileSync(rootFile, '[plugins."example@local"]\nenabled = false\n');
      writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
      configure(
        'project_root_markers = [".hg"]',
        project(placement.workspace),
        project(root, "trusted"),
      );
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });
      writeFileSync(layerFile, "");
      expect(runOf()).toMatchObject({ kind: "plug-in", file: rootFile, key: "plugins" });
      writeFileSync(rootFile, "");
      writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });
      // The workspace's own entry decides before the root's (`decision_for_dir`): untrusted, its layer is disabled
      // under the trusted root.
      configure(
        'project_root_markers = [".hg"]',
        project(placement.workspace, "untrusted"),
        project(root, "trusted"),
      );
      expect(() => derive()).not.toThrow();
      configure(project(placement.workspace, "trusted"));
      expect(runOf()).toMatchObject({ kind: "hook", file: layerFile, key: "hooks" });

      // A directory at the layer file's path cannot be read and stops Codex, trusted or not; bytes that are not
      // UTF-8 do too; an absent file is an empty layer.
      configure(project(placement.workspace, "untrusted"));
      rmSync(layerFile);
      mkdirSync(layerFile);
      expect(() => derive()).toThrow(/EISDIR/);
      rmSync(layerFile, { recursive: true });
      writeFileSync(join(placement.tree, ".codex", "settings"), "");
      symlinkSync(join(placement.tree, ".codex", "settings", "config.toml"), layerFile);
      expect(() => derive()).toThrow(/ENOTDIR/);
      rmSync(layerFile);
      writeFileSync(layerFile, Buffer.from([0x23, 0x20, 0xff, 0x0a]));
      expect(() => derive()).toThrow(`${layerFile} is not UTF-8`);
      rmSync(layerFile);
      expect(() => derive()).not.toThrow();

      // A `.git` directory without HEAD is no project root (discover_project_root): the walk passes it and the
      // marker root's trust reaches the layer; with a HEAD inside, the tree is its own root and that trust does not.
      writeFileSync(layerFile, layer);
      mkdirSync(join(placement.tree, ".git"), { recursive: true });
      configure('project_root_markers = [".git", ".hg"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({ kind: "server", file: layerFile, key: "mcp_servers" });
      writeFileSync(join(placement.tree, ".git", "HEAD"), "ref: refs/heads/main\n");
      expect(() => derive()).not.toThrow();

      // An absolute marker names its own path (absolutize), so standing anywhere it makes the tree its own root and
      // the parent's trusted layer is never read; the same marker spelled beside each directory reaches the parent,
      // whose layer alone names a run once the workspace's is emptied.
      rmSync(join(placement.tree, ".git"), { recursive: true });
      writeFileSync(layerFile, "");
      writeFileSync(join(root, "MARK"), "");
      writeFileSync(join(root, ".codex", "config.toml"), layer);
      configure(
        `project_root_markers = [${JSON.stringify(join(root, "MARK"))}]`,
        project(root, "trusted"),
      );
      expect(() => derive()).not.toThrow();
      configure('project_root_markers = ["MARK"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
      // A marker is resolved as a path, so a trailing separator on a file's name still finds the file.
      configure('project_root_markers = ["MARK/"]', project(root, "trusted"));
      expect(runOf()).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
      // A marker opening with `~` is read against the user home (AbsolutePathBuf::join), so one standing there
      // makes the tree its own root and the parent's trusted layer is never read.
      mkdirSync(join(placement.userHome, ".codex"), { recursive: true });
      configure('project_root_markers = ["~/.codex", ".hg"]', project(root, "trusted"));
      expect(() => derive()).not.toThrow();

      // An absolute marker under the claimed workspace is looked up where the tree holds it, as Codex sees the
      // marker at its cwd: standing there, the tree is its own root; missing there, the walk climbs to the parent.
      const claim = "/home/example/project";
      const claimed = { ...placement, workspace: claim };
      writeFileSync(join(placement.tree, "MARK"), "");
      configure(
        `project_root_markers = [${JSON.stringify(`${claim}/MARK`)}, ".hg"]`,
        project(root, "trusted"),
      );
      expect(() =>
        deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, claimed, NAMED),
      ).not.toThrow();
      configure(
        `project_root_markers = [${JSON.stringify(`${claim}/MISSING`)}, ".hg"]`,
        project(root, "trusted"),
      );
      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, claimed, NAMED)),
      ).toMatchObject({
        file: join(root, ".codex", "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// In a linked worktree Codex puts the main checkout's `.codex/config.toml` hooks table in place of the worktree
// layer's own (merge_root_checkout_project_hooks), a missing worktree file being an empty layer that still takes
// them, and removes the worktree's hooks where the main checkout has none; the other run tables stay the layer's.
test("a linked worktree's layer takes the main checkout's hooks table, named by that file, and loses its own where the main checkout has none, while its MCP servers table stays its own", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const root = dirname(placement.tree);
    const main = layRepositories(root, placement.tree);
    const home = join(placement.home, "config.toml");
    const mainFile = join(main, ".codex", "config.toml");
    const layerFile = join(placement.tree, ".codex", "config.toml");
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    const runOf = (): ExternalRun => refusedRun(derive);
    writeFileSync(
      home,
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n`,
    );
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    mkdirSync(join(main, ".codex"), { recursive: true });

    writeFileSync(mainFile, "[hooks.state.example]\nenabled = false\n");
    expect(runOf()).toMatchObject({ kind: "hook", file: mainFile, key: "hooks" });

    writeFileSync(mainFile, "# no hooks here\n");
    writeFileSync(layerFile, "[hooks.state.example]\nenabled = false\n");
    expect(() => derive()).not.toThrow();

    writeFileSync(layerFile, '[mcp_servers.docs]\ncommand = "docs-server"\n');
    expect(runOf()).toMatchObject({ kind: "server", file: layerFile, key: "mcp_servers" });
  });
});

// Codex spells a trust key by the path's canonical spelling first (normalized_project_trust_keys), so a workspace
// reached through a link is trusted under its real path; the control, the link's own path trusted, decides too.
test("a workspace reached through a link is trusted under its real path, the canonical key first", async () => {
  await withPlacement(
    { "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n' },
    (placement) => {
      const link = join(dirname(placement.tree), "link");
      symlinkSync(placement.tree, link);
      const linked = { ...placement, workspace: link, tree: link };
      const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, linked, NAMED);
      const trust = (key: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(key)}]\ntrust_level = "trusted"\n`,
        );

      for (const key of [placement.workspace, link]) {
        trust(key);
        const [refused] = attempt(derive);
        expect(refused, key).toBeInstanceOf(ExternalRunError);
        expect((refused as ExternalRunError).run).toMatchObject({
          kind: "server",
          file: join(link, ".codex", "config.toml"),
          key: "mcp_servers",
        });
      }

      // The canonical key decides before the given one: the real path trusted beside the link untrusted refuses,
      // and the reverse derives.
      const levels = (real: string, linked: string): void =>
        writeFileSync(
          join(placement.home, "config.toml"),
          `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "${real}"\n` +
            `[projects.${JSON.stringify(link)}]\ntrust_level = "${linked}"\n`,
        );
      levels("trusted", "untrusted");
      expect(attempt(derive)[0]).toBeInstanceOf(ExternalRunError);
      levels("untrusted", "trusted");
      expect(() => derive()).not.toThrow();

      // The active project's trust reads the canonical spelling first too (ProjectTrustLookup::from_paths): with
      // the real path untrusted the AGENTS.md beside the layer leaves the request, with it trusted it stays.
      writeFileSync(join(placement.tree, "AGENTS.md"), "# Linked project\n");
      rmSync(join(placement.tree, ".codex", "config.toml"));
      expect(JSON.stringify(inputOf(derive()))).not.toContain("Linked project");
      levels("trusted", "untrusted");
      expect(JSON.stringify(inputOf(derive()))).toContain("Linked project");
    },
  );
});

// A layer under a laid tree is trusted under the claim and named by its claimed path, as the harness names it; a
// claim standing on no host is canonicalized lexically, so one spelled with a trailing separator is trusted under
// the path without it.
test("a trusted layer under a laid tree refuses by its claimed path, a trailing separator on the claim canonicalized away", async () => {
  await withPlacement(
    { "workspace/.codex/config.toml": '[mcp_servers.docs]\ncommand = "docs-server"\n' },
    (placement) => {
      const claimed = join(dirname(placement.tree), "claimed");
      const laid = { ...placement, workspace: `${claimed}/` };
      writeFileSync(
        join(placement.home, "config.toml"),
        `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(claimed)}]\ntrust_level = "trusted"\n`,
      );
      expect(
        refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, laid, NAMED)),
      ).toMatchObject({
        file: join(claimed, ".codex", "config.toml"),
        key: "mcp_servers",
      });
    },
  );
});

// The hooks page places a hooks.json beside config.toml, in the home and in a trusted project's .codex; Codex runs
// its hooks once reviewed and trusted, so the file refuses as a run outside the process by its first event, a file
// naming no event, or one Codex discards for certain, passing.
test("a hooks.json in the home or in a trusted layer refuses as ExternalRunError by its first event; one naming no event, or one Codex cannot read as UTF-8 or JSON, derives", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const hooks = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
    });
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    const home = join(placement.home, "hooks.json");
    writeFileSync(
      join(placement.home, "config.toml"),
      "model_auto_compact_token_limit = 1000000\n",
    );

    writeFileSync(home, hooks);
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: home,
      key: "hooks.UserPromptSubmit",
    });
    // A firing event with one entry refuses by name whatever the entry's shape, the refusal wider than Codex's
    // acceptance (a group as a map or as serde's list, a unit variant mapped to an object, a duplicate key, a
    // negative zero, a lone surrogate, a bare number): the derive never says Codex discards a file it would load,
    // and --live leaves the file to Codex.
    for (const entry of [
      '{"hooks":[{"type":"command","command":"echo context"}]}',
      '[null,[{"type":"command","command":"echo context"}]]',
      '{"hooks":[{"type":"command","command":"echo context","onFailure":{"block":{}}}]}',
      '{"hooks":[],"hooks":[{"type":"command","command":"echo context"}]}',
      '{"hooks":[{"type":"command","command":"echo context","timeout":-0}]}',
      '{"hooks":[{"type":"command","command":"\\ud800"}]}',
      "1",
    ]) {
      writeFileSync(home, `{"hooks":{"SessionStart":[${entry}]}}`);
      expect(refusedRun(derive), entry).toMatchObject({
        kind: "hook",
        file: home,
        key: "hooks.SessionStart",
      });
    }
    // A positional file (serde takes a struct as a list of its fields in declaration order: the description, then
    // the events, SessionStart the eighth) refuses by the event at its index.
    writeFileSync(
      home,
      '[null,[[],[],[],[],[],[],[],[{"hooks":[{"type":"command","command":"echo context"}]}]]]',
    );
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: home,
      key: "hooks.SessionStart",
    });
    // An empty hooks member, an event with no entry, a key naming no event, and a file Codex discards for certain
    // (not UTF-8, not JSON) pass over.
    for (const text of [
      JSON.stringify({ hooks: {} }),
      JSON.stringify({ hooks: { UserPromptSubmit: [] } }),
      JSON.stringify({
        hooks: { UserPromptExpansion: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
      Buffer.concat([
        Buffer.from('{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo '),
        Buffer.from([0xff]),
        Buffer.from('"}]}]}}'),
      ]),
      "{",
    ]) {
      writeFileSync(home, text);
      expect(() => derive(), text.toString()).not.toThrow();
    }
    rmSync(home);

    const layer = join(placement.tree, ".codex", "hooks.json");
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    writeFileSync(layer, hooks);
    expect(() => derive()).not.toThrow();
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(placement.workspace)}]\ntrust_level = "trusted"\n`,
    );
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: join(placement.workspace, ".codex", "hooks.json"),
      key: "hooks.UserPromptSubmit",
    });
  });
});

// In a linked worktree Codex reads the hooks file from the main checkout's hooks folder (`hooks_config_folder`,
// discovery.rs), never the worktree's own: the main checkout's hooks.json refuses, the worktree's own passes.
test("a trusted linked worktree's hooks.json is the main checkout's, the worktree's own passing", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (placement) => {
    const root = dirname(placement.tree);
    const main = layRepositories(root, placement.tree);
    const hooks = JSON.stringify({
      hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
    });
    const derive = () => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED);
    writeFileSync(
      join(placement.home, "config.toml"),
      `model_auto_compact_token_limit = 1000000\n[projects.${JSON.stringify(main)}]\ntrust_level = "trusted"\n`,
    );
    mkdirSync(join(placement.tree, ".codex"), { recursive: true });
    mkdirSync(join(main, ".codex"), { recursive: true });

    writeFileSync(join(placement.tree, ".codex", "hooks.json"), hooks);
    expect(() => derive()).not.toThrow();
    writeFileSync(join(main, ".codex", "hooks.json"), hooks);
    expect(refusedRun(derive)).toMatchObject({
      kind: "hook",
      file: join(main, ".codex", "hooks.json"),
      key: "hooks.UserPromptSubmit",
    });
  });
});

// The hooks file is named as Codex spells the folder, the directory's `.codex` under the claim, where the tree's
// spelling reaches it through a link and the file is read at the link's target on this host.
test("a trusted layer's hooks.json under a claim is named by the claimed folder where the tree is spelled through a link", async () => {
  await withPlacement({ "workspace/AGENTS.md": "# Example project\n" }, (laid) => {
    const link = join(dirname(laid.tree), "link");
    symlinkSync(laid.tree, link);
    const placement = { ...laid, workspace: "/claimed/project", tree: link };
    writeFileSync(
      join(placement.home, "config.toml"),
      'model_auto_compact_token_limit = 1000000\n[projects."/claimed/project"]\ntrust_level = "trusted"\n',
    );
    mkdirSync(join(laid.tree, ".codex"), { recursive: true });
    writeFileSync(
      join(laid.tree, ".codex", "hooks.json"),
      JSON.stringify({
        hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo context" }] }] },
      }),
    );

    expect(
      refusedRun(() => deriveRequest(stepless(), ownProfile(PROFILE), GO_ON, placement, NAMED)),
    ).toMatchObject({
      kind: "hook",
      file: "/claimed/project/.codex/hooks.json",
      key: "hooks.UserPromptSubmit",
    });
  });
});
