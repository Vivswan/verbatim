// The view's reads over one planted host tree, through the two tables a derive meets: this host's own (the tree at
// the claim, the host as it is) and a fence's (the claim's entry blanked, the tree and the declared paths bound).
// The rule the readings pin: both are one mount table walked as the kernel walks it, so a path the fence binds
// reads the same on both, and a path under the fence's fresh entry that no bind carries reads as nothing there
// while this host reads the file.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import {
  entriesOf,
  FRESH,
  holdsIn,
  homeViewOf,
  hostFileOf,
  identityOf,
  isDirectoryAt,
  isFileAt,
  isLaidIdentity,
  reachedBinds,
  readdirAt,
  readTextAt,
  repositoryDirectoriesIn,
  resolveIn,
  statOf,
  type View,
  viewOf,
} from "../../../../src/harnesses/contract/placement/view.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import { LINK_OUTSIDE, planFor } from "../../../../src/sandbox/fence/select/plan.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

/** A planted tree under a scratch root: a workspace whose AGENTS.md links to a file beside the workspace. */
interface Planted {
  readonly root: string;
  readonly workspace: string;
  readonly shared: string;
  readonly userHome: string;
  [Symbol.dispose](): void;
}

function planted(): Planted {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-view-"));
  try {
    const root = realpathSync(scratch.path);
    const workspace = join(root, "workspace");
    const shared = join(root, "shared.md");
    const userHome = join(root, "os-home");
    mkdirSync(workspace);
    mkdirSync(userHome);
    writeFileSync(shared, "Shared rule.\n");
    writeFileSync(join(workspace, "notes.txt"), "notes\n");
    symlinkSync(join("..", "shared.md"), join(workspace, "AGENTS.md"));

    return { root, workspace, shared, userHome, [Symbol.dispose]: () => scratch[Symbol.dispose]() };
  } catch (error) {
    scratch[Symbol.dispose]();
    throw error;
  }
}

function hostPlacement(tree: Planted, workspace = tree.workspace): Placement {
  return { home: tree.userHome, userHome: tree.userHome, workspace, tree: tree.workspace };
}

/** The fence's table over the host: the scratch's top-level entry blanked, the tree bound at the claim, and `binds` carried beside it. */
function fenced(
  tree: Planted,
  claim: string,
  binds: readonly { at: string; from: string }[],
): View {
  const entry = `${sep}${tree.root.split(sep)[1]}`;

  return viewOf({
    ...hostPlacement(tree, claim),
    mounts: {
      base: "host",
      fresh: [entry],
      binds: [{ at: claim, from: tree.workspace }, ...binds],
    },
  });
}

function code(read: () => unknown): string | undefined {
  try {
    read();

    return undefined;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code;
  }
}

test("this host's placement reads the workspace as it stands: a link out of the workspace is followed to the host's file, and the claim resolves to the tree", () => {
  using tree = planted();
  const view = viewOf(hostPlacement(tree));

  expect(resolveIn(view, join(tree.workspace, "AGENTS.md")).real).toBe(tree.shared);
  expect(readTextAt(view, join(tree.workspace, "AGENTS.md"))).toBe("Shared rule.\n");
  expect(
    entriesOf(view, tree.workspace)
      .map((item) => item.name)
      .sort(),
  ).toEqual(["AGENTS.md", "notes.txt"]);
});

test("a claim elsewhere shows the tree bound at the claim: the tree's files read under the claim, and a link out of the tree is walked from the claim's coordinates, as the kernel walks it inside the fence", () => {
  using tree = planted();
  const claim = join(tree.root, "claimed", "project");
  const view = viewOf(hostPlacement(tree, claim));

  expect(readTextAt(view, join(claim, "notes.txt"))).toBe("notes\n");
  // `../shared.md` leads out of the tree and is walked from the claim: it lands beside the claim, in the fresh
  // directory this host lacks, never beside the tree's own directory.
  expect(code(() => readTextAt(view, join(claim, "AGENTS.md")))).toBe("ENOENT");
  expect(statOf(view, join(tree.root, "claimed"))).toBe(FRESH);

  // Once this host holds the claim's parent, with a file beside the claim, the link lands on that file.
  mkdirSync(join(tree.root, "claimed"));
  writeFileSync(join(tree.root, "claimed", "shared.md"), "Claim rule.\n");
  const beside = viewOf(hostPlacement(tree, claim));
  expect(readTextAt(beside, join(claim, "AGENTS.md"))).toBe("Claim rule.\n");
  expect(resolveIn(beside, join(claim, "AGENTS.md")).real).toBe(
    join(tree.root, "claimed", "shared.md"),
  );
});

test("a fence's table: the fresh entry hides the host around the tree, a link of the tree into it resolving to nothing, while a bind carrying the target at its spelling reads the same bytes again", () => {
  using tree = planted();
  const hidden = fenced(tree, tree.workspace, []);
  const shown = fenced(tree, tree.workspace, [{ at: tree.shared, from: tree.shared }]);

  expect(readTextAt(hidden, join(tree.workspace, "notes.txt"))).toBe("notes\n");
  expect(code(() => hostFileOf(hidden, join(tree.workspace, "AGENTS.md")))).toBe("ENOENT");
  expect(code(() => statOf(hidden, tree.shared))).toBe("ENOENT");

  // The tree is bound at the claim, so its link resolves inside the fence, to the bound target where it reaches it.
  expect(readTextAt(shown, join(tree.workspace, "AGENTS.md"))).toBe("Shared rule.\n");
  expect(resolveIn(shown, join(tree.workspace, "AGENTS.md")).real).toBe(tree.shared);
  // The way down to the bind stands as fresh directories, the bound file listed by its name.
  expect(statOf(shown, tree.root)).toBe(FRESH);
  expect(
    entriesOf(shown, tree.root)
      .map((item) => item.name)
      .sort(),
  ).toEqual(["shared.md", "workspace"]);
});

// What a read reaches on this host outside the tree is what a fence must bind for a run inside it to read the same
// bytes, at the place the harness walks to it: a file above the workspace, a marker directory probed above it, a
// directory listed above it, a file above reached through a link (at the spelling walked, from the file behind the
// link); the target of a link out of the workspace, at its real place (the fence binds the workspace as it stands,
// so the run inside follows the link there too); a file under the workspace reaches nothing, nor does a path that
// is missing or a directory the claim sits under, which the fence makes itself. The one view decides: a file under
// a home read through the placement's view is declared like any other (the fence lays the home's copy elsewhere),
// one read through the home view is nobody's to declare, whatever its path. The fence's own table reaches nothing
// on the host: every read there lands in a bind, in the bound tree or in the fresh entry.
test("reachedBinds lists what the placement's view reached outside the tree, each at the place the harness walks to it, once, in the order reached, a home view's reads never; a fence's table reaches nothing", () => {
  using tree = planted();
  const parent = join(tree.root, "parent");
  const above = join(tree.root, "CLAUDE.md");
  const marker = join(tree.root, ".jj");
  const linked = join(tree.root, "linked.md");
  mkdirSync(parent);
  mkdirSync(marker);
  writeFileSync(join(parent, "rule.md"), "Parent rule.\n");
  writeFileSync(above, "Above.\n");
  symlinkSync(join(parent, "rule.md"), linked);
  writeFileSync(join(tree.userHome, "home.md"), "Home.\n");
  writeFileSync(join(tree.userHome, "note.md"), "Note.\n");
  // Two links above the workspace of the wrong kind for their probes: a marker that is a file, an instruction file
  // that is a directory; neither is kept, so the fence's plan never meets them.
  symlinkSync(above, join(tree.root, ".hg"));
  symlinkSync(parent, join(tree.root, "DIR.md"));
  const placement = { ...hostPlacement(tree), home: join(tree.userHome, ".harness") };

  const binds = reachedBinds(viewOf(placement), [
    (view) => {
      readTextAt(view, join(tree.workspace, "AGENTS.md"));
      readTextAt(view, join(tree.workspace, "notes.txt"));
      readTextAt(homeViewOf(view, placement), join(tree.userHome, "home.md"));
      readTextAt(view, join(tree.userHome, "note.md"));
      isFileAt(view, join(tree.root, "missing.md"));
      isFileAt(view, above);
      isDirectoryAt(view, marker);
      isDirectoryAt(view, tree.root);
      readdirAt(view, parent);
      readTextAt(view, linked);
      readTextAt(view, join(tree.workspace, "AGENTS.md"));
      expect(isDirectoryAt(view, join(tree.root, ".hg"))).toBe(false);
      expect(isFileAt(view, join(tree.root, "DIR.md"))).toBe(false);
      expect(
        repositoryDirectoriesIn(view, tree.workspace, [{ name: ".hg", directory: true }]),
      ).toEqual([tree.workspace]);
    },
  ]);

  expect(binds).toEqual([
    { at: tree.shared, from: tree.shared },
    { at: join(tree.userHome, "note.md"), from: join(tree.userHome, "note.md") },
    { at: above, from: above },
    { at: marker, from: marker },
    { at: parent, from: parent },
    { at: linked, from: join(parent, "rule.md") },
  ]);

  const fencedView = fenced(tree, tree.workspace, [{ at: tree.shared, from: tree.shared }]);
  readTextAt(fencedView, join(tree.workspace, "AGENTS.md"));
  readTextAt(fencedView, tree.shared);
  expect(isFileAt(fencedView, above)).toBe(false);
  expect([...fencedView.reached.values()]).toEqual([]);
});

// Two walks a lexical join settles on its own, which the view leaves to the kernel: a dot-dot after a name
// nothing stands at is a missing path (path_resolution(7); node's own read of the link is the control), never the
// name beside it; and a link at an ancestor of the claim is this host's to follow, where a fence's fresh entry
// replaces it with a directory of its own. The link's text is spelled by hand: `join` would collapse the dot-dot.
test("a dot-dot in a link's target walks through the missing name, as the kernel does, and a link at an ancestor of the claim resolves on this host and stands fresh under the fence's entry", () => {
  using tree = planted();
  writeFileSync(join(tree.workspace, "prompt.md"), "Prompt.\n");
  symlinkSync(
    `${tree.workspace}${sep}missing${sep}..${sep}prompt.md`,
    join(tree.root, "dotted.md"),
  );
  const host = viewOf(hostPlacement(tree));

  expect(code(() => readFileSync(join(tree.root, "dotted.md")))).toBe("ENOENT");
  expect(code(() => hostFileOf(host, join(tree.root, "dotted.md")))).toBe("ENOENT");

  const session = join(tree.root, "session");
  mkdirSync(join(tree.root, "home-dir", "project"), { recursive: true });
  writeFileSync(join(tree.root, "home-dir", "project", "prompt.md"), "Real.\n");
  symlinkSync(join(tree.root, "home-dir"), session);
  const claim = join(session, "project");
  // This host: the claim's parent is a link, which the kernel follows, so the tree bound there reads at the claim.
  const linked = viewOf({ ...hostPlacement(tree), workspace: claim });
  expect(readTextAt(linked, join(claim, "prompt.md"))).toBe("Prompt.\n");
  // The fence: the entry is fresh, so `session` is a directory of the fence's own, and the tree stands under it.
  const fencedView = fenced(tree, claim, []);
  expect(readTextAt(fencedView, join(claim, "prompt.md"))).toBe("Prompt.\n");
  expect(statOf(fencedView, session)).toBe(FRESH);
});

// A caller's home inside the claimed workspace while the tree stands elsewhere: the fence binds the tree whole at
// the claim and lays the home under the sandbox's root, so the placement's view shows the tree's file at the home's
// spelling and the home view this host's home file, which every home read goes through; a home outside the claim,
// or a fence's table, needs no second view. What the home view reaches it keeps on its own record, declared nowhere.
test("homeViewOf reads a home as it stands on this host, where the placement's view shows the tree's file at a home inside the claim, and through a link into the claimed directory alike", () => {
  using tree = planted();
  const claim = join(tree.root, "claimed");
  const home = join(claim, ".home");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(tree.workspace, ".home"));
  writeFileSync(join(home, "settings.json"), "host home\n");
  writeFileSync(join(tree.workspace, ".home", "settings.json"), "tree file\n");
  const placement: Placement = {
    home,
    userHome: tree.userHome,
    workspace: claim,
    tree: tree.workspace,
  };
  const view = viewOf(placement);
  const homes = homeViewOf(view, placement);

  expect(readTextAt(view, join(home, "settings.json"))).toBe("tree file\n");
  expect(readTextAt(homes, join(home, "settings.json"))).toBe("host home\n");

  // A home file linked into the claimed workspace's own directory reads the host's file there, as the fence copies
  // it, never the tree's file at that spelling.
  writeFileSync(join(claim, "linked.json"), "host claim file\n");
  writeFileSync(join(tree.workspace, "linked.json"), "tree file\n");
  symlinkSync(join(claim, "linked.json"), join(home, "link.json"));
  expect(readTextAt(homes, join(home, "link.json"))).toBe("host claim file\n");
  expect(readTextAt(view, join(claim, "linked.json"))).toBe("tree file\n");

  // A home read declares nothing on the placement's view, a link out of the home included: the fence lays the
  // home's copy, so the home view keeps its own record, which no launch reads.
  symlinkSync(join(tree.root, "shared.md"), join(home, "out.json"));
  expect(readTextAt(homes, join(home, "out.json"))).toBe("Shared rule.\n");
  expect([...view.reached.values()].filter((bind) => bind.from === tree.shared)).toEqual([]);
});

// A link above the workspace is declared at its spelling from the file behind it; the fence's plan refuses that
// spelling by name, since no tree the fence shows carries the link (the plan's own rule for a configured spelling
// through a link), so a check on such a workspace refuses instead of quoting a file the fenced run cannot reach.
test("a read through a link above the workspace is declared at the link's spelling, which the fence's plan refuses by name", () => {
  using tree = planted();
  const claim = join(tree.root, "claimed", "project");
  const linked = join(tree.root, "CLAUDE.md");
  symlinkSync(tree.shared, linked);
  const placement: Placement = {
    ...hostPlacement(tree, claim),
    home: join(tree.userHome, ".harness"),
  };

  const binds = reachedBinds(viewOf(placement), [(view) => readTextAt(view, linked)]);
  expect(binds).toEqual([{ at: linked, from: tree.shared }]);
  expect(
    planFor({
      at: claim,
      workspace: { kind: "bind", tree: tree.workspace },
      root: join(tree.root, "sandbox"),
      needed: [],
      readOnly: [],
      searched: [],
      configured: binds,
      fresh: [],
    }),
  ).toEqual({ refused: `${linked} ${LINK_OUTSIDE}` });
});

// Inside the fence a home entry is a laid copy under the sandbox's root and the workspace stands bound at the claim,
// so a home file linked to a workspace file is a second file there, a link inside the entry's tree stays one file,
// and no host directory holds a laid path; a workspace path is its place in the view. The identities tell them so,
// which the rule and skill dedupes and the containment checks of every plug-in go by.
test("identityOf tells a home entry's files as the fence lays them and a workspace path by its place in the view; holdsIn holds no laid path under a host root", () => {
  using tree = planted();
  const home = join(tree.userHome, ".harness");
  mkdirSync(join(home, "rules"), { recursive: true });
  writeFileSync(join(home, "rules", "own.md"), "own\n");
  symlinkSync("own.md", join(home, "rules", "twin.md"));
  symlinkSync(join(tree.workspace, "notes.txt"), join(home, "rules", "notes.md"));
  const placement = { ...hostPlacement(tree), home };
  const view = viewOf(placement, [{ root: "home", path: "rules", kind: "rule root" }]);
  const homes = homeViewOf(view, placement);

  expect(identityOf(homes, join(home, "rules", "twin.md"))).toBe(
    identityOf(homes, join(home, "rules", "own.md")),
  );
  expect(identityOf(homes, join(home, "rules", "notes.md"))).not.toBe(
    identityOf(view, join(tree.workspace, "notes.txt")),
  );
  expect(holdsIn(homes, tree.userHome, join(home, "rules", "own.md"))).toBe(false);
  expect(holdsIn(homes, join(home, "rules"), join(home, "rules", "twin.md"))).toBe(true);
  expect(identityOf(view, join(tree.workspace, "AGENTS.md"))).toBe(tree.shared);
  expect(holdsIn(view, tree.root, join(tree.workspace, "AGENTS.md"))).toBe(true);
  expect(holdsIn(view, tree.workspace, join(tree.workspace, "AGENTS.md"))).toBe(false);

  // A home named through a linked parent: the entry's files are the entry's under the spelling given and under the
  // real path the kernel resolves it to, one identity, marked as laid.
  const linked = join(tree.root, "linked-home");
  symlinkSync(tree.userHome, linked);
  const spelled = { ...placement, home: join(linked, ".harness") };
  const spelledHomes = homeViewOf(
    viewOf(spelled, [{ root: "home", path: "rules", kind: "rule root" }]),
    spelled,
  );
  const viaLink = identityOf(spelledHomes, join(linked, ".harness", "rules", "own.md"));
  expect(viaLink).toBe(identityOf(spelledHomes, join(home, "rules", "own.md")));
  expect(isLaidIdentity(viaLink)).toBe(true);
  expect(isLaidIdentity(identityOf(view, join(tree.workspace, "AGENTS.md")))).toBe(false);
});

// The table alone says what the fence shows: a tree apart from its claim stands at its own path too, as the fence's
// plan binds a layered lower apart from the claim, so a link out of the claim landing there is the lower's own and
// declares nothing; a tree holding its claim (a recorded cwd under the directory the caller names) stands at the
// claim alone, the plan binding such a lower nowhere else, so the same link lands where the fence shows nothing and
// is declared from this host at its real place, which the plan then binds.
test("a link out of the claim into the tree is declared where the tree holds the claim, the fence showing the tree at the claim alone, and not where the tree stands apart, shown at its own path", () => {
  using tree = planted();
  // The tree's own top holds a link that a walk from the claim's coordinates leaves the claim by.
  symlinkSync(join("..", "shared.md"), join(tree.root, "AGENTS.md"));
  symlinkSync(join("..", "workspace", "notes.txt"), join(tree.workspace, "SELF.md"));

  const holding = viewOf({ ...hostPlacement(tree), tree: tree.root });
  expect(holding.binds).toEqual([]);
  expect(readTextAt(holding, join(tree.workspace, "AGENTS.md"))).toBe("Shared rule.\n");
  expect([...holding.reached.values()]).toEqual([{ at: tree.shared, from: tree.shared }]);

  const apart = viewOf(hostPlacement(tree, join(tree.root, "elsewhere")));
  expect(apart.binds).toEqual([tree.workspace]);
  expect(readTextAt(apart, join(tree.root, "elsewhere", "SELF.md"))).toBe("notes\n");
  expect([...apart.reached.values()]).toEqual([]);
});
