// The derive's project over a placement against the harness's own resolve (2.7.0 Project.resolve) over the same
// layout standing on this host: each modelled row lays the claimed layout at its fence paths, asks the vendor there
// (its git and hg run for real, HOME at the row's home), then moves the laid parts to host places apart and removes
// the claim's fresh ancestors, so the derive reads them only through the placement's view (the tree bound at the
// claim, each other part bound at its place, the ancestors fresh); the two must agree on the root, the version
// control, the canonical directory and the id. Each refused row (a state the repository layer's reading or the
// fence refuses, GAPS git-modelled) is laid the same way and the derive must refuse it by name, pointing at the
// live run; the input is trusted, so no state ordinary sessions never produce is laid. Each row's temp tree is a
// disposable the test's scope removes.

import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Project } from "@opencode/core/project";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { Global } from "@opencode/util/global";
import { Effect } from "effect";
import { outputFileSync } from "fs-extra/esm";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { resolvedProject } from "../../../../src/harnesses/opencode/discovery/discovery.ts";
import { projectIdOf } from "../../../../src/harnesses/opencode/session/project.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import {
  committedRepository,
  git,
  initRepository,
  rewrittenRepository,
} from "../../../helpers/host/git.ts";

// The rows lay repositories, run git, and run the harness's own resolver over them.
setDefaultTimeout(CHILD_CAP);

/** What both sides say of a claim: the project's directory, its version control, the canonical directory the id digests, and the id. */
interface Said {
  readonly directory: string;
  readonly vcs: string | undefined;
  readonly canonical: string;
  readonly id: string;
}

/**
 * The claimed layout a row lays under the scratch root: the claim, the ancestor the fence makes fresh, the parts
 * the fence binds (the claim's own tree first, each a directory under the fresh ancestor), directories removed
 * before either side reads, and host directories the view hides.
 */
interface Layout {
  readonly claim: string;
  readonly fresh: string;
  readonly parts: readonly string[];
  readonly removed?: readonly string[];
  readonly hidden?: readonly string[];
}

interface Scratch {
  readonly root: string;
  readonly userHome: string;
  git(cwd: string, ...args: string[]): string;
  file(path: string, text: string): void;
}

interface Row {
  readonly name: string;
  lay(scratch: Scratch): Layout;
}

const REMOTE = "https://example.com/Octocat/Example.git";

/** A repository at `directory` with `commits` empty commits, made by the shared git runner under the scratch's home. */
function repositoryAt(scratch: Scratch, directory: string, commits: number): string {
  initRepository(directory, scratch.userHome);
  for (let index = 0; index < commits; index += 1) {
    scratch.git(directory, "commit", "-q", "--allow-empty", "-m", `commit ${index}`);
  }

  return directory;
}

const ROWS: readonly Row[] = [
  {
    name: "a repository at the claim with an origin takes the remote's id",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "remote", "add", "origin", REMOTE);

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a gitfile naming a repository under a declared skill root, relative to the claim",
    lay(scratch) {
      const team = join(scratch.root, "claimed", "team");
      const claim = join(team, "app");
      const skills = join(team, ".agents", "skills");
      const repo = repositoryAt(scratch, join(skills, "repo"), 0);
      scratch.file(join(repo, ".git", "opencode"), "store-id\n");
      mkdirSync(claim, { recursive: true });
      scratch.file(join(claim, ".git"), "gitdir: ../.agents/skills/repo/.git\n");

      return { claim, fresh: team, parts: [claim, skills] };
    },
  },
  {
    name: "a cached id file linked to a host file the view hides",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      const outside = join(scratch.root, "outside");
      repositoryAt(scratch, claim, 0);
      symlinkSync(join(outside, "id"), join(claim, ".git", "opencode"));

      return { claim, fresh: dirname(claim), parts: [claim], hidden: [outside] };
    },
  },
  {
    name: "a regular file named .hg at the claim",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      scratch.file(join(claim, ".hg"), "not a store\n");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a linked work tree at the claim, its main work tree a declared bind beside it",
    lay(scratch) {
      const team = join(scratch.root, "claimed", "team");
      const main = repositoryAt(scratch, join(team, "main"), 1);
      const claim = join(team, "app");
      scratch.git(main, "worktree", "add", "-q", claim);

      return { claim, fresh: team, parts: [claim, main] };
    },
  },
  {
    name: "a separate git directory under the fresh ancestor, bound beside the claim",
    lay(scratch) {
      const team = join(scratch.root, "claimed", "team");
      const claim = join(team, "app");
      const store = join(team, "store");
      mkdirSync(store, { recursive: true });
      scratch.git(team, "init", "-q", `--separate-git-dir=${join(store, "repo.git")}`, claim);
      scratch.file(join(store, "repo.git", "opencode"), "separate-id\n");

      return { claim, fresh: team, parts: [claim, store] };
    },
  },
  {
    name: "a bare repository at the claim",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 0);
      scratch.git(claim, "config", "core.bare", "true");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "an origin in the userless scp form",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "remote", "add", "origin", "example.com:octocat/example");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "HEAD a detached object name",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      writeFileSync(join(claim, ".git", "HEAD"), `${scratch.git(claim, "rev-parse", "HEAD")}\n`);

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a repository under a directory named outside ASCII",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "t\u00e9am", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "remote", "add", "origin", REMOTE);

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a local clone's origin is a path, no remote: the root commit names the project",
    lay(scratch) {
      const source = committedRepository(scratch.root, "source");
      const claim = join(scratch.root, "claimed", "team", "app");
      mkdirSync(dirname(claim), { recursive: true });
      scratch.git(scratch.root, "clone", "-q", source, claim);

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "an origin one insteadOf in the user configuration rewrites",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      mkdirSync(claim, { recursive: true });
      rewrittenRepository(scratch.userHome, claim);

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a safe.directory key in the user configuration",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "config", "--global", "safe.directory", "*");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "the worktreeConfig extension, the work tree's own configuration file on",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "config", "core.repositoryformatversion", "1");
      scratch.git(claim, "config", "extensions.worktreeConfig", "true");
      scratch.git(claim, "config", "--worktree", "core.bare", "false");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a linked work tree of a bare repository, the bare directory a declared bind beside it",
    lay(scratch) {
      const team = join(scratch.root, "claimed", "team");
      const source = committedRepository(scratch.root, "source");
      const store = join(team, "store.git");
      mkdirSync(team, { recursive: true });
      scratch.git(scratch.root, "clone", "-q", "--bare", source, store);
      const claim = join(team, "app");
      scratch.git(store, "worktree", "add", "-q", claim);

      return { claim, fresh: team, parts: [claim, store] };
    },
  },
  {
    name: "a bare .git above the claim, its directory a declared bind",
    lay(scratch) {
      const repo = join(scratch.root, "claimed", "team", "repo");
      const claim = join(repo, "sub");
      mkdirSync(claim, { recursive: true });
      scratch.git(scratch.root, "init", "-q", "--bare", join(repo, ".git"));

      return { claim, fresh: dirname(repo), parts: [claim, repo] };
    },
  },
];

/** A laid git state the repository layer's reading or the fence refuses: the derive refuses it by name, the message naming `names` and pointing at the live run. */
interface Refused extends Row {
  readonly names: string;
}

const REFUSED: readonly Refused[] = [
  {
    name: "a core.worktree placing the work tree above the tree the fence shows at the claim",
    names: "places its work tree at",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "remote", "add", "origin", REMOTE);
      scratch.git(claim, "config", "core.worktree", "../..");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a separate git directory the fence shows nowhere",
    names: "which the fence shows nowhere",
    lay(scratch) {
      const team = join(scratch.root, "claimed", "team");
      const claim = join(team, "app");
      const store = join(team, "store");
      mkdirSync(store, { recursive: true });
      scratch.git(team, "init", "-q", `--separate-git-dir=${join(store, "repo.git")}`, claim);

      return { claim, fresh: team, parts: [claim], removed: [store] };
    },
  },
  {
    name: "two insteadOf prefixes leading the origin, of which git applies the longest",
    names: "names an origin led by 2 insteadOf prefixes",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "remote", "add", "origin", REMOTE);
      scratch.git(claim, "config", "url.https://one.example.com/.insteadOf", "https://");
      scratch.git(
        claim,
        "config",
        "url.https://two.example.com/.insteadOf",
        "https://example.com/",
      );

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a repository keeping its refs in reftable files, which the layer does not read",
    names: "keeps its refs in reftable files",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      mkdirSync(dirname(claim), { recursive: true });
      scratch.git(scratch.root, "init", "-q", "-b", "main", "--ref-format=reftable", claim);
      scratch.git(claim, "commit", "-q", "--allow-empty", "-m", "commit 0");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
  {
    name: "a credentials-in-URL setting, a key outside the layer's canonical table",
    names: "transfer.credentialsinurl stands outside git's canonical configuration",
    lay(scratch) {
      const claim = join(scratch.root, "claimed", "team", "app");
      repositoryAt(scratch, claim, 1);
      scratch.git(claim, "config", "transfer.credentialsInUrl", "warn");

      return { claim, fresh: dirname(claim), parts: [claim] };
    },
  },
];

/** What the harness's own resolve says of `claim` as the layout stands, HOME at the scratch's home while it runs. */
async function vendorSaid(root: string, userHome: string, claim: string): Promise<Said> {
  const global = join(root, "global");
  const program = Effect.gen(function* () {
    const project = yield* Project.Service;

    return yield* project.resolve(claim as never, { persist: false });
  });
  const home = process.env.HOME;
  process.env.HOME = userHome;
  try {
    const resolved = (await Effect.runPromise(
      program.pipe(
        Effect.provide(LayerNode.compile(Project.node)),
        Effect.provideService(
          Global.Service,
          Global.make({
            home: userHome,
            config: join(userHome, ".config", "opencode"),
            data: join(global, "data"),
            cache: join(global, "cache"),
            state: join(global, "state"),
            log: join(global, "log"),
            bin: join(global, "bin"),
            repos: join(global, "repos"),
            tmp: join(global, "tmp"),
          } as never),
        ),
      ) as Effect.Effect<{
        id: string;
        directory: string;
        canonical: string;
        vcs?: { type: string };
      }>,
    )) as { id: string; directory: string; canonical: string; vcs?: { type: string } };

    return {
      directory: resolved.directory,
      vcs: resolved.vcs?.type,
      canonical: resolved.canonical,
      id: resolved.id,
    };
  } finally {
    if (home === undefined) delete process.env.HOME;
    else process.env.HOME = home;
  }
}

/** What the derive says of the claim over `placement`. */
function deriveSaid(placement: Placement): Said {
  const project = resolvedProject(placement);
  const id = projectIdOf(project);
  if (project.vcs === "git") {
    return { directory: project.root, vcs: "git", canonical: project.git.main, id };
  }

  return { directory: project.root, vcs: project.vcs, canonical: project.root, id };
}

/** The placement the derive reads the laid layout through, once the parts are moved aside and the fresh ancestors removed. */
function placedApart(root: string, home: string, userHome: string, layout: Layout): Placement {
  const parts = join(root, "parts");
  mkdirSync(parts);
  // Each part keeps its own name and its parent's under the host place, so a non-ASCII name stays in the host
  // path the derive reads.
  const moved = layout.parts.map((part) => {
    const to = join(parts, basename(dirname(part)), basename(part));
    mkdirSync(dirname(to), { recursive: true });
    renameSync(part, to);

    return { from: to, at: part };
  });
  rmSync(layout.fresh, { recursive: true, force: true });
  for (const hidden of layout.hidden ?? []) outputFileSync(join(hidden, "id"), "HOST\n");
  const [tree, ...binds] = moved as [
    { from: string; at: string },
    ...{ from: string; at: string }[],
  ];

  return {
    home,
    userHome,
    workspace: layout.claim,
    tree: tree.from,
    mounts: { base: "host", fresh: [layout.fresh, ...(layout.hidden ?? [])], binds },
  };
}

function laidScratch(root: string): { readonly scratch: Scratch; readonly home: string } {
  const userHome = join(root, "user-home");
  const home = join(root, "harness-home");
  mkdirSync(userHome);
  mkdirSync(home);

  return {
    scratch: {
      root,
      userHome,
      git: (cwd, ...args) => git(cwd, userHome, args),
      file: outputFileSync,
    },
    home,
  };
}

for (const row of ROWS) {
  test(`the derive agrees with the harness's resolve: ${row.name}`, async () => {
    using scratchRoot = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-oracle-"));
    const root = scratchRoot.path;
    const { scratch, home } = laidScratch(root);
    const layout = row.lay(scratch);
    for (const gone of layout.removed ?? []) rmSync(gone, { recursive: true, force: true });

    const vendor = await vendorSaid(root, scratch.userHome, layout.claim);
    const placement = placedApart(root, home, scratch.userHome, layout);
    expect(deriveSaid(placement)).toEqual(vendor);
  });
}

for (const row of REFUSED) {
  test(`the derive refuses a git state by name: ${row.name}`, () => {
    using scratchRoot = mkdtempDisposableSync(join(tmpdir(), "verbatim-opencode-oracle-"));
    const root = scratchRoot.path;
    const { scratch, home } = laidScratch(root);
    const layout = row.lay(scratch);
    for (const gone of layout.removed ?? []) rmSync(gone, { recursive: true, force: true });
    const placement = placedApart(root, home, scratch.userHome, layout);
    expect(() => deriveSaid(placement)).toThrow(row.names);
    expect(() => deriveSaid(placement)).toThrow("run with --live");
  });
}
