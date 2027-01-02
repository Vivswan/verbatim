// The discovery over the tree the harness sees, read through two placements laid from one planted host tree: the
// caller's (the plain derive on this host) and a sandbox's (the check, laid as captureLive lays it). The rule the
// readings pin: both are one mount table walked as the kernel walks it, so wherever the fence binds what the host
// has, the two agree, and where the fence blanks the host (its fresh entry), the sandbox reads the blank.

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { ConfigDiscovery } from "@opencode/core/config/discovery";
import { SkillFile } from "@opencode/core/config/plugin/skill-file";
import { SkillScan } from "@opencode/core/config/plugin/skill-scan";
import { Location } from "@opencode/core/location";
import { Project } from "@opencode/schema/project";
import { AbsolutePath } from "@opencode/schema/schema";
import { LayerNode } from "@opencode/util/effect/layer-node";
import { FSUtil } from "@opencode/util/fs-util";
import { Global } from "@opencode/util/global";
import { Hash } from "@opencode/util/hash";
import { Effect, Option } from "effect";
import { outputFileSync } from "fs-extra/esm";
import { viewOf } from "../../../../src/harnesses/contract/placement/view.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import {
  ancestorSkillRoots,
  discoveryOf,
  projectConfigurationsOf,
  resolvedProject,
  type Skill,
} from "../../../../src/harnesses/opencode/discovery/discovery.ts";
import { runEnvironmentOf } from "../../../../src/harnesses/opencode/launch/environment.ts";
import { projectIdOf } from "../../../../src/harnesses/opencode/session/project.ts";
import { containers } from "../../../../src/sandbox/fence/backends/container.ts";
import { LINK_OUTSIDE } from "../../../../src/sandbox/fence/select/plan.ts";
import type { FenceBackend } from "../../../../src/sandbox/fence/select/records.ts";
import { within } from "../../../../src/shared/paths.ts";
import { osTempDir, tempRoot } from "../../../../src/shared/temp.ts";
import { CHILD_CAP } from "../../../helpers/host/constants.ts";
import { git, initRepository } from "../../../helpers/host/git.ts";
import { laySandbox } from "./laid.ts";

// The rows lay trees and run git.
setDefaultTimeout(CHILD_CAP);

const MEMORY = "# Example memory\n\nKeep answers short.\n";

// The two reads of one discovery, as the request makes them, each test reading the placement afresh.
function skillsOf(placement: Placement, builtIn: readonly Skill[]): Map<string, Skill> {
  return discoveryOf(viewOf(placement), placement, environmentOf(placement)).skills(builtIn);
}

function instructionBlockOf(placement: Placement): string {
  return discoveryOf(viewOf(placement), placement, environmentOf(placement)).instructionBlock();
}

/** The spellings the launch declares, the binds' own place left to the tests of it. */
function declaredAt(placement: Placement): string[] {
  return ancestorSkillRoots(placement).map((bind) => bind.at);
}

/** The planted host tree's roots: a harness home, an user home holding the config directory's AGENTS.md, and a workspace. */
interface Planted {
  readonly root: string;
  readonly home: string;
  readonly userHome: string;
  readonly workspace: string;
  [Symbol.dispose](): void;
}

function planted(): Planted {
  const root = tempRoot("verbatim-opencode-discovery-");
  const home = join(root.path, "home");
  const userHome = join(root.path, "user-home");
  const workspace = join(root.path, "workspace");
  mkdirSync(home, { recursive: true });
  mkdirSync(join(userHome, ".config", "opencode"), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(userHome, ".config", "opencode", "AGENTS.md"), MEMORY);

  return {
    root: root.path,
    home,
    userHome,
    workspace,
    [Symbol.dispose]: () => root[Symbol.dispose](),
  };
}

/** A skill file under `dir`, the folder made. */
function skillFile(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Marks ${name}\n---\n\nSay ${name}.\n`,
  );
}

/** A skill planted under `root` as the folder `id`, listed under `name`. */
function plantSkill(root: string, id: string, name: string): void {
  skillFile(join(root, id), name);
}

/** A link at `at` to `target`, the folder above it made. */
function linkAt(at: string, target: string): void {
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(target, at);
}

/** The three roots a derive is placed in, and the tree when it is not the workspace. */
interface Roots {
  readonly home: string;
  readonly userHome: string;
  readonly workspace: string;
  readonly tree?: string;
}

function placementOf(roots: Roots): Placement {
  return {
    home: roots.home,
    userHome: roots.userHome,
    workspace: roots.workspace,
    tree: roots.tree ?? roots.workspace,
  };
}

/** The two placements one planted tree is read through: the caller's as given, and a sandbox's laid from it as captureLive lays one, with the fence's own plan on it; and the sandbox's root. */
interface Both extends AsyncDisposable {
  readonly caller: Placement;
  readonly sandbox: Placement;
  readonly sandboxRoot: string;
}

async function layBoth(roots: Roots, claimed = true): Promise<Both> {
  const caller = placementOf(roots);
  const laid = await laySandbox(caller, claimed);

  return {
    caller,
    sandbox: laid.placement,
    sandboxRoot: laid.root,
    [Symbol.asyncDispose]: () => laid[Symbol.asyncDispose](),
  };
}

// The environment the fenced run starts from over a placement, with the OS's temp directory as a request made here.
function environmentOf(placement: Placement): Readonly<Record<string, string>> {
  return runEnvironmentOf(placement, osTempDir());
}

function namesOf(skills: Map<string, Skill>): string[] {
  return [...skills.values()].map((skill) => skill.name);
}

/** The refusal every entry point gives a claim inside a scanned skill root, naming the root where the kernel puts it. */
function held(claim: string, root: string): string {
  return `the workspace ${claim} sits inside the skill root ${root}, which the harness scans whole and the fence does not carry: name a workspace outside every skill root above it`;
}

/** The refusal on every entry point of this host's placement, and at the launch's walk before a sandbox is laid, as the check runs it: no sandbox placement exists for a refused workspace. */
async function expectRefused(roots: Roots, message: string): Promise<void> {
  const caller = placementOf(roots);
  expect(() => ancestorSkillRoots(caller)).toThrow(message);
  expect(() => skillsOf(caller, [])).toThrow(message);
  expect(() => instructionBlockOf(caller)).toThrow(message);
  await expect(layBoth(roots)).rejects.toThrow(message);
}

// A claim inside a skill root the harness scans whole is refused by name on every entry point of this host's
// placement and at the launch's walk, so no sandbox is laid for it, where the root is found through a link: the OS
// home linked, its entry linked, or its skills folder linked.
test.each([
  {
    name: "the user home linked, the claim spelled through the real one",
    lay: (place: Planted): { readonly roots: Roots; readonly root: string } => {
      const real = join(place.root, "real-home");
      const link = join(place.root, "home-link");
      plantSkill(join(real, ".claude", "skills"), "sib", "Sib");
      symlinkSync(real, link);

      return {
        roots: {
          home: place.home,
          userHome: link,
          workspace: join(real, ".claude", "skills", "sub"),
        },
        root: join(real, ".claude", "skills"),
      };
    },
  },
  {
    name: "the home's .claude entry linked, the claim inside the target's skills",
    lay: (place: Planted): { readonly roots: Roots; readonly root: string } => {
      const real = join(place.root, "real-claude");
      plantSkill(join(real, "skills"), "sib", "Sib");
      symlinkSync(real, join(place.userHome, ".claude"));

      return {
        roots: {
          home: place.home,
          userHome: place.userHome,
          workspace: join(real, "skills", "sub"),
        },
        root: join(real, "skills"),
      };
    },
  },
  {
    name: "the home's skills folder linked, the claim inside the target",
    lay: (place: Planted): { readonly roots: Roots; readonly root: string } => {
      const shared = join(place.root, "shared-skills");
      plantSkill(shared, "sib", "Sib");
      linkAt(join(place.userHome, ".claude", "skills"), shared);

      return {
        roots: { home: place.home, userHome: place.userHome, workspace: join(shared, "sub") },
        root: shared,
      };
    },
  },
])("a claim inside the home's skill root is refused on both placements: $name", async ({ lay }) => {
  using place = planted();
  const { roots, root } = lay(place);
  skillFile(join(roots.workspace, "inner"), "Inner");
  await expectRefused(roots, held(roots.workspace, root));

  const tree = join(place.root, "tree");
  skillFile(join(tree, "inner"), "Tree Inner");
  await expectRefused({ ...roots, tree }, held(roots.workspace, root));
});

// A link's target is walked as the kernel walks it, name by name, a `..` after a link stepping up from the link's
// target and a missing name under one ending the walk: both placements read what the kernel reads. Each link's
// text is written as text, since `join` would collapse its `..` before the kernel ever walked it.
test.each([
  {
    name: "a dot-dot after a link inside a declared root lands where the kernel lands",
    lay: (_place: Planted, team: string): string[] => {
      const skills = join(team, ".agents", "skills");
      mkdirSync(join(skills, ".store", "real-p", "sub"), { recursive: true });
      skillFile(join(skills, ".store", "real-p", "sk"), "Kernel In Root");
      skillFile(join(skills, ".store", "fake-p", "sk"), "Lexical In Root");
      symlinkSync(join("..", "real-p", "sub"), join(skills, ".store", "fake-p", "sublink"));
      symlinkSync(".store/fake-p/sublink/../sk", join(skills, "linked-skill"));

      return ["Kernel In Root"];
    },
    absent: ["Lexical In Root"],
  },
  {
    name: "a missing name under a dot-dot in the workspace's own link ends the walk, as the kernel's ENOENT does",
    lay: (_place: Planted, team: string): string[] => {
      const app = join(team, "app");
      skillFile(join(app, "real-skills", "ghost"), "Ghost");
      linkAt(join(app, ".agents", "skills"), "../no-such-dir/../real-skills");

      return [];
    },
    absent: ["Ghost"],
  },
  {
    name: "a dot-dot after a linked directory inside the workspace steps up from the link's target",
    lay: (_place: Planted, team: string): string[] => {
      const app = join(team, "app");
      mkdirSync(join(app, "other", "real-sub"), { recursive: true });
      skillFile(join(app, "other", "actual-skills", "kernel-target"), "Kernel Target");
      skillFile(join(app, "a", "actual-skills", "lexical-target"), "Lexical Target");
      symlinkSync(join("..", "other", "real-sub"), join(app, "a", "dirlink"));
      linkAt(join(app, ".agents", "skills"), "../a/dirlink/../actual-skills");

      return ["Kernel Target"];
    },
    absent: ["Lexical Target"],
  },
])("$name", async ({ lay, absent }) => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  mkdirSync(app, { recursive: true });
  const present = lay(place, team);
  await using both = await layBoth({ home: place.home, userHome: place.userHome, workspace: app });
  for (const placement of [both.caller, both.sandbox]) {
    const names = namesOf(skillsOf(placement, []));
    for (const name of present) expect(names).toContain(name);
    for (const name of absent) expect(names).not.toContain(name);
  }
});

// The project configuration files are the discovery's over the view, named as the harness sees them: the claim's own
// and its `.opencode` directory's (the tree's, bound at the claim), and a directory's above the claim on this host
// (the launch declares the file its walk read there, so the sandbox has it bound where it stands); never the laid
// tree's own host ancestors', nor the home's configuration directory's, which is the user configuration.
test("projectConfigurationsOf lists the claim's files, its .opencode directory's and the claim's host ancestors' as the harness names them, the sandbox's too through the declared bind, never the laid tree's ancestors' nor the home's own", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const claim = join(team, "app");
  const tree = join(place.root, "elsewhere", "tree");
  mkdirSync(join(tree, ".opencode"), { recursive: true });
  mkdirSync(team, { recursive: true });
  // The texts come substituted as the harness substitutes them before its parse: a file token read relative to the
  // configuration's directory through the view, an env token the variable (an unset one the empty string), a
  // missing file the empty string under the harness's own warning.
  // A variable reads the environment the fenced harness starts from (TERM is `dumb` there whatever the caller's),
  // and `~` the placement's user home, not the caller's.
  writeFileSync(join(tree, "a.txt"), "1\n");
  writeFileSync(join(tree, "dumb.txt"), "4\n");
  writeFileSync(join(tree, "xterm.txt"), "5\n");
  writeFileSync(join(place.userHome, "h.txt"), "6\n");
  writeFileSync(
    join(tree, "opencode.json"),
    '{ "a": {file:a.txt}, "m": {file:missing.txt}, "t": {file:{env:TERM}.txt}, "h": {file:~/h.txt} }',
  );
  // The variables are the fenced run's whole environment (the launch's over the fence's base), so the launch's own
  // OPENCODE_CONFIG is present beside the base's XDG_CONFIG_HOME, and the package's home seam, set for the call,
  // reads as unset there.
  writeFileSync(
    join(tree, ".opencode", "opencode.jsonc"),
    '{ "b": 2, "e": "{env:VERBATIM_TEST_UNSET_VARIABLE}", "home": "{env:HOME}", "config": "{env:XDG_CONFIG_HOME}", "pin": "{env:OPENCODE_CONFIG}", "seam": "{env:OPENCODE_TEST_HOME}" }',
  );
  const callerTerm = process.env.TERM;
  writeFileSync(join(team, "opencode.json"), '{ "c": 3 }');
  writeFileSync(join(place.root, "elsewhere", "opencode.json"), '{ "d": 4 }');
  writeFileSync(join(place.userHome, ".config", "opencode", "opencode.json"), '{ "e": 5 }');
  await using both = await layBoth({
    home: place.home,
    userHome: place.userHome,
    workspace: claim,
    tree,
  });
  // The sandbox's home holds what the placement lays and no more, so `~/h.txt` is empty there, as the fenced run
  // reads it.
  const own = (placement: Placement, home: string) => [
    {
      path: join(claim, "opencode.json"),
      text: `{ "a": 1, "m": , "t": 4, "h": ${home} }`,
      references: ["a.txt", "missing.txt", "dumb.txt"]
        .map((name) => join(claim, name))
        .concat(join(placement.userHome, "h.txt")),
    },
    {
      path: join(claim, ".opencode", "opencode.jsonc"),
      text: `{ "b": 2, "e": "", "home": "${placement.userHome}", "config": "${join(placement.userHome, ".config")}", "pin": "${join(placement.userHome, ".config", "opencode", "opencode.json")}", "seam": "" }`,
      references: [],
    },
  ];
  try {
    process.env.TERM = "xterm";
    expect(projectConfigurationsOf(both.caller, environmentOf(both.caller))).toEqual([
      { path: join(team, "opencode.json"), text: '{ "c": 3 }', references: [] },
      ...own(both.caller, "6"),
    ]);
    expect(projectConfigurationsOf(both.sandbox, environmentOf(both.sandbox))).toEqual([
      { path: join(team, "opencode.json"), text: '{ "c": 3 }', references: [] },
      ...own(both.sandbox, ""),
    ]);
  } finally {
    if (callerTerm === undefined) delete process.env.TERM;
    else process.env.TERM = callerTerm;
  }
});

// The claim is a mount point: its tree stands there on both placements, a host link, a missing name or a file on
// the way above it notwithstanding. On this host the tree stands where the kernel puts the claim (the links above
// followed as far as they go), as the harness here would name it; in the fence the claim's ancestors are fresh, so
// the sandbox names it as spelled.
interface Claimed {
  readonly userHome: string;
  readonly workspace: string;
  readonly hostAt: string;
}

test.each([
  {
    name: "a linked ancestor with the host holding another tree at the claim",
    lay: (place: Planted): Claimed => {
      const real = join(place.root, "real-home");
      const link = join(place.root, "home-link");
      const host = join(real, "code", "app");
      skillFile(join(host, ".opencode", "skill", "host-own"), "Host Own");
      outputFileSync(join(host, "AGENTS.md"), "host-agents\n");
      symlinkSync(real, link);

      return { userHome: link, workspace: join(link, "code", "app"), hostAt: host };
    },
  },
  {
    name: "a linked ancestor with nothing on the host at the claim",
    lay: (place: Planted): Claimed => {
      const real = join(place.root, "real-home");
      const link = join(place.root, "home-link");
      mkdirSync(join(real, "code"), { recursive: true });
      symlinkSync(real, link);

      return {
        userHome: link,
        workspace: join(link, "code", "deleted-app"),
        hostAt: join(real, "code", "deleted-app"),
      };
    },
  },
  {
    name: "a file on the host where the claim's parent stands",
    lay: (place: Planted): Claimed => {
      const real = join(place.root, "real-dir");
      outputFileSync(join(real, "blocker"), "a file\n");
      symlinkSync(real, join(place.root, "sym-dir"));

      return {
        userHome: place.userHome,
        workspace: join(place.root, "sym-dir", "blocker", "app"),
        hostAt: join(real, "blocker", "app"),
      };
    },
  },
])("the tree stands at the claim on both placements: $name", async ({ lay }) => {
  using place = planted();
  const { userHome, workspace, hostAt } = lay(place);
  const tree = join(place.root, "tree");
  skillFile(join(tree, ".opencode", "skill", "tree-own"), "Tree Own");
  outputFileSync(join(tree, "AGENTS.md"), "tree-agents\n");
  await using both = await layBoth({ home: place.home, userHome, workspace, tree });
  for (const placement of [both.caller, both.sandbox]) {
    const names = namesOf(skillsOf(placement, []));
    expect(names).toContain("Tree Own");
    expect(names).not.toContain("Host Own");
  }
  expect(instructionBlockOf(both.caller)).toContain(
    `Instructions from: ${hostAt}/AGENTS.md\ntree-agents\n`,
  );
  expect(instructionBlockOf(both.sandbox)).toContain(
    `Instructions from: ${workspace}/AGENTS.md\ntree-agents\n`,
  );
});

// A check derives each turn over the sandbox's placement with that turn's snapshot as the tree, while the mounts
// still name the laid tree at the claim: the view binds the placement's tree at the claim (the per-turn snapshot
// wins), so the derive quotes the snapshot's file and lists its skill, not the laid tree's.
test("a per-turn snapshot tree over a sandbox placement is what the view shows at the claim, over the mounts' laid tree", async () => {
  using place = planted();
  const { userHome } = place;
  const workspace = join(place.root, "team", "app");
  mkdirSync(workspace, { recursive: true });
  const tree = join(place.root, "tree");
  skillFile(join(tree, ".opencode", "skill", "tree-own"), "Tree Own");
  outputFileSync(join(tree, "AGENTS.md"), "tree-agents\n");
  const snapshot = join(place.root, "snapshot");
  skillFile(join(snapshot, ".opencode", "skill", "snapshot-own"), "Snapshot Own");
  outputFileSync(join(snapshot, "AGENTS.md"), "snapshot-agents\n");
  await using both = await layBoth({ home: place.home, userHome, workspace, tree });
  const turn: Placement = { ...both.sandbox, tree: snapshot };

  const names = namesOf(skillsOf(turn, []));
  expect(names).toContain("Snapshot Own");
  expect(names).not.toContain("Tree Own");
  expect(instructionBlockOf(turn)).toContain(
    `Instructions from: ${workspace}/AGENTS.md\nsnapshot-agents\n`,
  );
  expect(instructionBlockOf(turn)).not.toContain("tree-agents");
});

// The claim spelled through a link to the user home, the home itself canonical: on this host the kernel puts the claim
// under the home, so the home's roots are the home's (dropped above), the home holds the walk, and a file between
// is quoted; the fence binds what that walk declared, so the sandbox lists the same.
test("a claim spelled through a link to a canonical user home reads the home's roots as the home's on both placements, the file between quoted on this host", async () => {
  using place = planted();
  const real = join(place.root, "real-home");
  const link = join(place.root, "sym-home");
  plantSkill(join(real, ".agents", "skills"), "shared", "Home");
  plantSkill(join(place.root, ".agents", "skills"), "shared", "Group");
  outputFileSync(join(real, "code", "AGENTS.md"), "between\n");
  mkdirSync(join(real, "code", "app"), { recursive: true });
  mkdirSync(join(real, ".config", "opencode"), { recursive: true });
  symlinkSync(real, link);

  await using both = await layBoth({
    home: place.home,
    userHome: real,
    workspace: join(link, "code", "app"),
  });
  expect(declaredAt(both.caller)).toEqual([join(place.root, ".agents", "skills")]);
  for (const placement of [both.caller, both.sandbox]) {
    expect(skillsOf(placement, []).get("shared")?.name).toBe("Group");
  }
  expect(instructionBlockOf(both.caller)).toContain(
    `Instructions from: ${real}/code/AGENTS.md\nbetween\n`,
  );
  expect(instructionBlockOf(both.sandbox)).not.toContain("between");

  plantSkill(join(place.root, ".agents", "skills"), "above", "Above");
  await using config = await layBoth({
    home: place.home,
    userHome: real,
    workspace: join(link, ".config", "opencode"),
  });
  expect(declaredAt(config.caller)).toEqual([]);
  for (const placement of [config.caller, config.sandbox]) {
    expect(namesOf(skillsOf(placement, []))).not.toContain("Above");
  }
});

// A skill root above the claim linked to the claim itself: the discovery reads the tree under the root's spelling
// on this host (the harness scans the workspace under a second spelling), and the launch declares the root from the
// tree's directory; the fence, whose fresh entry holds the root's link and nothing carries it, refuses the claim by
// the root's name before it is laid (`LINK_OUTSIDE`), so a check refuses where the plain derive reads. A link
// inside the claim to the claim stays the tree's own.
test("a skill root above the claim linked to the claim reads the tree on this host, declared from the tree's directory, and the fence refuses the claim by the root's name", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  skillFile(join(app, "host-sk"), "Host Claim Skill");
  const root = join(team, ".agents", "skills");
  linkAt(root, join("..", "app"));
  const source = join(place.root, "source");
  skillFile(join(source, "tree-sk"), "Tree Skill");

  for (const [tree, listed] of [
    [source, "Tree Skill"],
    [app, "Host Claim Skill"],
  ] as const) {
    const roots = { home: place.home, userHome: place.userHome, workspace: app, tree };
    expect(namesOf(skillsOf(placementOf(roots), []))).toEqual([listed]);
    expect(ancestorSkillRoots(placementOf(roots))).toEqual([
      { at: root, from: realpathSync(tree) },
    ]);
    await expect(layBoth(roots)).rejects.toThrow(`${root} ${LINK_OUTSIDE}`);
  }
});

// A relative link under a linked ancestor is relative to the link's real holder, as the kernel reads it: the home's
// entry reached through the linked home and its own spelling resolve to one place, so each placement lists the
// shared skill once, under one id, and the launch declares no root.
test("a relative link under a linked user home resolves from its real holder: each placement lists the shared skill once and the launch declares no root", async () => {
  using place = planted();
  const real = join(place.root, "b", "real-home");
  const link = join(place.root, "a", "home-link");
  plantSkill(join(place.root, "b", "shared-agents", "skills"), "shared", "Shared");
  mkdirSync(join(real, "code", "app"), { recursive: true });
  symlinkSync(join("..", "shared-agents"), join(real, ".agents"));
  linkAt(link, real);
  const workspace = join(link, "code", "app");

  await using both = await layBoth({ home: place.home, userHome: link, workspace });
  expect(declaredAt(both.caller)).toEqual([]);
  for (const placement of [both.caller, both.sandbox]) {
    const skills = skillsOf(placement, []);
    expect(skills.get("shared")?.name).toBe("Shared");
    expect(skills.size).toBe(1);
  }
});

// The config directory as the claim: the harness walks no ancestor from its own config directory, so a root above
// is listed by neither placement and declared by none; the instruction walk differs as the home laid apart differs.
test("the config directory as the claim lists its own skills and no root above on both placements; the caller's walk reaches the home, the sandbox's stops at the claim", async () => {
  using place = planted();
  plantSkill(join(place.root, ".agents", "skills"), "above", "Above");
  const config = join(place.userHome, ".config", "opencode");
  plantSkill(join(config, "skill"), "own", "Own");
  outputFileSync(join(place.userHome, ".config", "AGENTS.md"), "between\n");

  await using both = await layBoth({
    home: place.home,
    userHome: place.userHome,
    workspace: config,
  });
  expect(declaredAt(both.caller)).toEqual([]);
  for (const placement of [both.caller, both.sandbox]) {
    const names = namesOf(skillsOf(placement, []));
    expect(names).toContain("Own");
    expect(names).not.toContain("Above");
  }

  const caller = instructionBlockOf(both.caller);
  expect(caller.split(`Instructions from: ${config}/AGENTS.md\n`).length - 1).toBe(1);
  expect(caller).toContain(`Instructions from: ${place.userHome}/.config/AGENTS.md\nbetween\n`);
  const sandbox = instructionBlockOf(both.sandbox);
  expect(sandbox).toContain(
    `Instructions from: ${both.sandbox.userHome}/.config/opencode/AGENTS.md\n`,
  );
  expect(sandbox).toContain(`Instructions from: ${config}/AGENTS.md\n`);
  expect(sandbox).not.toContain("between");
});

// A link inside a declared root to a place the fence blanks: the derive's walk reaches the skill through the link,
// so the launch declares the skill's directory and file as binds at the link's own spelling, and the sandbox's
// derive lists it as this host's does.
test("a link inside a declared root to a target under the fresh entry is listed on this host and in the sandbox, its directory and file declared at the link's spelling", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  mkdirSync(app, { recursive: true });
  const hidden = join(place.root, "e", "hidden-skill", "secret");
  skillFile(hidden, "Secret");
  linkAt(join(team, ".agents", "skills", "secret"), hidden);

  await using both = await layBoth({ home: place.home, userHome: place.userHome, workspace: app });
  expect(declaredAt(both.caller)).toEqual([join(team, ".agents", "skills")]);
  expect(namesOf(skillsOf(both.caller, []))).toContain("Secret");
  expect(namesOf(skillsOf(both.sandbox, []))).toContain("Secret");
});

// The five layouts: a claim under a home entry, a linked user home and a linked ancestor
// entry, a tree reached through a link, a claim inside the home's skill root, and the config directory as the claim.
test("a claim under a home entry reads its own skills and instruction file on both placements, the entry above it the fence's fresh directory; the global file is quoted once where the walk reaches it again", async () => {
  using place = planted();
  for (const under of [
    join(place.userHome, ".claude", "project"),
    join(place.userHome, ".config", "opencode", "sub"),
  ]) {
    mkdirSync(under, { recursive: true });
    writeFileSync(join(under, "AGENTS.md"), "under\n");
    plantSkill(join(under, ".opencode", "skill"), "own", "Own");
    await using both = await layBoth({
      home: place.home,
      userHome: place.userHome,
      workspace: under,
    });
    for (const placement of [both.caller, both.sandbox]) {
      expect(skillsOf(placement, []).get("own")?.name).toBe("Own");
      expect(instructionBlockOf(placement)).toContain(
        `Instructions from: ${under}/AGENTS.md\nunder\n`,
      );
    }
    const global = `Instructions from: ${place.userHome}/.config/opencode/AGENTS.md\n`;
    expect(instructionBlockOf(both.caller).split(global).length - 1).toBe(1);
  }
});

test("a linked user home, and an ancestor entry linked to the home's config directory, read the same on both placements: the home's roots are the home's, declared by neither", async () => {
  using place = planted();
  const link = join(place.root, "home-link");
  symlinkSync(place.userHome, link);
  const team = join(place.root, "team");
  const app = join(team, "app");
  mkdirSync(app, { recursive: true });
  const above = join(place.root, ".agents", "skills");
  plantSkill(above, "shared", "Group");
  plantSkill(join(place.userHome, ".agents", "skills"), "shared", "Home");

  await using linked = await layBoth({ home: place.home, userHome: link, workspace: app });
  expect(declaredAt(linked.caller)).toEqual([above]);
  for (const placement of [linked.caller, linked.sandbox]) {
    expect(skillsOf(placement, []).get("shared")?.name).toBe("Group");
  }

  symlinkSync(join(place.userHome, ".config", "opencode"), join(team, ".opencode"));
  plantSkill(join(place.userHome, ".config", "opencode", "skill"), "config-only", "Config Only");
  await using under = await layBoth({ home: place.home, userHome: place.userHome, workspace: app });
  expect(declaredAt(under.caller)).toEqual([above]);
  for (const placement of [under.caller, under.sandbox]) {
    const skills = skillsOf(placement, []);
    expect(skills.get("config-only")?.name).toBe("Config Only");
    expect(skills.get("shared")?.name).toBe("Group");
  }
});

test("a tree reached through a link names its skills under the claim: a compatibility root linking to the tree's own root yields the claimed directory's name", () => {
  using place = planted();
  const real = join(place.root, "real-tree");
  mkdirSync(join(real, ".agents"), { recursive: true });
  symlinkSync("..", join(real, ".agents", "skills"));
  writeFileSync(
    join(real, "SKILL.md"),
    "---\nname: Rooted\ndescription: Marks Rooted\n---\n\nSay Rooted.\n",
  );
  const link = join(place.root, "link-tree");
  symlinkSync(real, link);
  const skills = skillsOf(
    placementOf({
      home: place.home,
      userHome: place.userHome,
      workspace: join(place.root, "claims", "ws"),
      tree: link,
    }),
    [],
  );
  expect(skills.get("ws")?.name).toBe("Rooted");
  expect([...skills.keys()]).not.toContain("real-tree");
});

test("a claim inside the home's own skill root is refused by name on both placements and every entry point, before the home's roots are set apart", async () => {
  using place = planted();
  const root = join(place.userHome, ".claude", "skills");
  plantSkill(root, "sib", "Sib");
  const inside = join(root, "sub");
  skillFile(join(inside, "inner"), "In Ws");
  await expectRefused(
    { home: place.home, userHome: place.userHome, workspace: inside },
    held(inside, root),
  );
});

// The home's global instruction file reached through a link: on this host the harness quotes the link's target, as
// its resolve follows it, and the plain derive does too; a sandbox's home carries the file as a copy, so the derive
// at the sandbox's placement and the fenced harness quote the copy's path. The check compares the sandbox's derive
// with the live request, like with like; a comparator reading the caller's derive against the live would go red on
// the path, which this control shows differs.
test("the home's global instruction file through a link: the caller quotes the target, the sandbox quotes the laid copy's path", async () => {
  using place = planted();
  const target = join(place.userHome, "dotfiles", "AGENTS.md");
  outputFileSync(target, "linked memory\n");
  rmSync(join(place.userHome, ".config", "opencode", "AGENTS.md"));
  symlinkSync(target, join(place.userHome, ".config", "opencode", "AGENTS.md"));

  await using both = await layBoth({
    home: place.home,
    userHome: place.userHome,
    workspace: place.workspace,
  });
  const caller = instructionBlockOf(both.caller);
  const sandbox = instructionBlockOf(both.sandbox);
  expect(caller).toContain(`Instructions from: ${target}\nlinked memory\n`);
  expect(sandbox).toContain(
    `Instructions from: ${both.sandbox.userHome}/.config/opencode/AGENTS.md\nlinked memory\n`,
  );
  expect(caller).not.toBe(sandbox);
});

// A sandbox whose run claims nothing (no recorded cwd, no workspace named) gets no plan: the placement carries no
// mounts, so the derive reads the host as it is above the sandbox's own tree, as the fenced harness does there;
// a run that claims the workspace carries the plan's view, its entry blanked and the tree bound at the claim.
test("a sandbox that claims nothing carries the host's table with the fence's remade entry fresh and reads the host above its own tree; one that claims carries the plan's fresh entry and binds", async () => {
  using place = planted();
  plantSkill(join(place.userHome, ".agents", "skills"), "home-sk", "Home Sk");
  const caller = placementOf({
    home: place.home,
    userHome: place.userHome,
    workspace: place.workspace,
  });

  await using unclaimed = await layBoth(caller, false);
  // bwrap remakes /dev and covers /tmp whatever the run claims, so the table is the host's with those entries fresh
  // and the run's own trees under them bound back, the temp root when it sits under /tmp; nothing of the caller's.
  expect(unclaimed.sandbox.mounts).toMatchObject({ base: "host", fresh: ["/dev", "/tmp"] });
  const binds = unclaimed.sandbox.mounts?.binds ?? [];
  expect(binds.some((bind) => bind.at === unclaimed.sandboxRoot)).toBe(
    within("/tmp", unclaimed.sandboxRoot),
  );
  expect(binds.filter((bind) => !within("/dev", bind.at) && !within("/tmp", bind.at))).toEqual([]);
  plantSkill(join(unclaimed.sandboxRoot, ".agents", "skills"), "root-sk", "Root Sk");
  const names = namesOf(skillsOf(unclaimed.sandbox, []));
  expect(names).toContain("Home Sk");
  expect(names).toContain("Root Sk");

  await using claimed = await layBoth(caller, true);
  const { mounts } = claimed.sandbox;
  expect(mounts?.base).toBe("host");
  expect(mounts?.base === "host" ? mounts.fresh : undefined).toContain(
    `${sep}${place.workspace.split(sep)[1]}`,
  );
  expect(mounts?.binds).toContainEqual({ from: claimed.sandbox.tree, at: place.workspace });
});

// A claim under the caller's home: both placements list the project root's skill and, for an id the home's root and
// a root above the home both hold, the one above the home.
test("a claim under the caller's user home lists the roots above it alike on both placements, the root above the home winning an id the home's root holds too", async () => {
  using place = planted();
  const workspace = join(place.userHome, "code", "app");
  mkdirSync(workspace, { recursive: true });
  plantSkill(join(place.root, ".agents", "skills"), "shared", "Group");
  plantSkill(join(place.userHome, ".agents", "skills"), "shared", "Home");
  plantSkill(join(place.userHome, "code", ".opencode", "skills"), "near", "Near");

  await using both = await layBoth({ home: place.home, userHome: place.userHome, workspace });
  for (const placement of [both.caller, both.sandbox]) {
    const names = namesOf(skillsOf(placement, []));
    expect(names).toContain("Near");
    expect(names).toContain("Group");
    expect(names).not.toContain("Home");
  }
});

// The launch's walk and the sandbox's read the tree that stands at the claim, never the host's own contents there:
// a host-only link under the recorded cwd pointing above it is not the fence's, which shows the source tree.
test("the launch and the sandbox read the tree at the claim, not the host's contents there: a host-only link above the claim declares and refuses nothing", async () => {
  using place = planted();
  const recorded = join(place.root, "team", "app");
  mkdirSync(join(recorded, ".agents"), { recursive: true });
  symlinkSync("../..", join(recorded, ".agents", "skills"));
  const source = join(place.root, "source");
  mkdirSync(source, { recursive: true });

  await using both = await layBoth({
    home: place.home,
    userHome: place.userHome,
    workspace: recorded,
    tree: source,
  });
  expect(declaredAt(both.caller)).toEqual([]);
  for (const placement of [both.caller, both.sandbox]) {
    expect([...skillsOf(placement, []).keys()]).toEqual([]);
    expect(instructionBlockOf(placement)).toContain("Instructions from: ");
  }
});

// A global instruction file the harness's own resolve cannot settle (a link to itself; the entry a file where a
// directory stands) leaves the instructions unavailable on this host, where the harness quotes none; a sandbox lays
// no such file, so its derive and the fenced harness quote the workspace's own.
test.each([
  {
    name: "the home's .claude a regular file",
    plant: (userHome: string): void => {
      writeFileSync(join(userHome, ".claude"), "not a directory\n");
    },
  },
])(
  "instructions the harness cannot resolve are unavailable on this host: $name",
  async ({ plant }) => {
    using place = planted();
    rmSync(join(place.userHome, ".config", "opencode", "AGENTS.md"));
    plant(place.userHome);
    writeFileSync(join(place.workspace, "AGENTS.md"), "workspace\n");

    await using both = await layBoth({
      home: place.home,
      userHome: place.userHome,
      workspace: place.workspace,
    });
    expect(instructionBlockOf(both.caller)).toBe("");
    expect(instructionBlockOf(both.sandbox)).toContain(
      `Instructions from: ${place.workspace}/AGENTS.md\nworkspace\n`,
    );
  },
);

// A skill root above the claim that links strictly inside it: the discovery reads the tree there on this host,
// whatever the host holds at the claim, and the launch declares the root from the tree's directory; the fence,
// whose fresh entry holds the root's link and nothing carries it, refuses the claim by the root's name before it
// is laid (`LINK_OUTSIDE`).
test.each([
  {
    name: "the host holding another tree at the claim",
    plant: (app: string): void => skillFile(join(app, "sub", "host-sk"), "Host Sk"),
  },
  { name: "nothing at the claim on the host", plant: (): void => {} },
  {
    name: "a regular file at the claim on the host",
    plant: (app: string): void => outputFileSync(app, "a file\n"),
  },
])(
  "a skill root above the claim linking inside it reads the tree there on this host, whatever the host holds at the claim, and the fence refuses the claim by the root's name: $name",
  async ({ plant }) => {
    using place = planted();
    const team = join(place.root, "team");
    const app = join(team, "app");
    mkdirSync(team, { recursive: true });
    plant(app);
    const root = join(team, ".agents", "skills");
    linkAt(root, join("..", "app", "sub"));
    const source = join(place.root, "source");
    skillFile(join(source, "sub", "tree-sk"), "Tree Sk");

    const roots = { home: place.home, userHome: place.userHome, workspace: app, tree: source };
    expect(namesOf(skillsOf(placementOf(roots), []))).toEqual(["Tree Sk"]);
    expect(declaredAt(placementOf(roots))).toEqual([root]);
    await expect(layBoth(roots)).rejects.toThrow(`${root} ${LINK_OUTSIDE}`);
  },
);

// A link at the claim's own name: the tree stands at the claim's spelling, over the link, on both placements, as the
// fence binds it there; the link's target (the claim's parent, the user home, a skill root, the root itself) stays
// what it is above and is never covered by the tree.
test.each([
  { name: "its parent", target: (_place: Planted, team: string): string => team },
  { name: "the user home", target: (place: Planted): string => place.userHome },
  {
    name: "a skill root above it",
    target: (_place: Planted, team: string): string => join(team, ".agents", "skills"),
  },
  { name: "the root", target: (): string => sep },
])(
  "a claim that is a link to $name stands over the link on both placements",
  async ({ target }) => {
    using place = planted();
    const team = join(place.root, "team");
    plantSkill(join(team, ".agents", "skills"), "above", "Above");
    outputFileSync(join(team, "AGENTS.md"), "team-agents\n");
    const app = join(team, "app");
    symlinkSync(target(place, team), app);
    const source = join(place.root, "source");
    skillFile(join(source, ".opencode", "skill", "tree-own"), "Tree Own");
    outputFileSync(join(source, "AGENTS.md"), "tree-agents\n");

    await using both = await layBoth({
      home: place.home,
      userHome: place.userHome,
      workspace: app,
      tree: source,
    });
    expect(declaredAt(both.caller)).toEqual([join(team, ".agents", "skills")]);
    for (const placement of [both.caller, both.sandbox]) {
      const names = namesOf(skillsOf(placement, []));
      expect(names).toContain("Tree Own");
      expect(names).toContain("Above");
      expect(instructionBlockOf(placement)).toContain(
        `Instructions from: ${app}/AGENTS.md\ntree-agents\n`,
      );
    }
  },
);

// The project root is the harness's own resolve's: the parent of the first `.git` or `.hg` above the claim, so an
// enclosing Mercurial project's instruction file is quoted on this host, as the harness quotes it, and the launch
// declares that file, so the sandbox quotes it too (the CLI refuses such a workspace before either runs).
test("an enclosing Mercurial project's instruction file is quoted on this host and in the sandbox, the walk stopping at the project's root", async () => {
  using place = planted();
  const repo = join(place.root, "repo");
  mkdirSync(join(repo, ".hg"), { recursive: true });
  outputFileSync(join(repo, "AGENTS.md"), "Mercurial rules\n");
  outputFileSync(join(place.root, "AGENTS.md"), "above the project\n");
  const workspace = join(repo, "sub");
  mkdirSync(workspace, { recursive: true });

  await using both = await layBoth({ home: place.home, userHome: place.userHome, workspace });
  const caller = instructionBlockOf(both.caller);
  expect(caller).toContain(`Instructions from: ${repo}/AGENTS.md\nMercurial rules\n`);
  expect(caller).not.toContain("above the project");
  const sandbox = instructionBlockOf(both.sandbox);
  expect(sandbox).toContain(`Instructions from: ${repo}/AGENTS.md\nMercurial rules\n`);
  expect(sandbox).not.toContain("above the project");
});

/** The names the vendor's own discovery, scanner and parser list over this host's filesystem (its own node platform's, as the harness runs it) at `roots`: the control for a case where the caller's view is the host. */
async function vendorNamesOnHost(roots: Roots): Promise<string[]> {
  const directory = AbsolutePath.make(roots.workspace);
  const location = new Location.Info({
    directory,
    project: { id: Project.ID.global, directory, canonical: directory },
  });
  const program: Effect.Effect<
    string[],
    unknown,
    FSUtil.Service | Global.Service | Location.Service
  > = Effect.gen(function* () {
    const fs = yield* FSUtil.Service;
    const found = yield* ConfigDiscovery.discover({ system: false });
    const names = new Map<string, string>();
    const collect = (root: string): Effect.Effect<void, FSUtil.Error, FSUtil.Service> =>
      Effect.gen(function* () {
        for (const file of yield* SkillScan.scan(root)) {
          const content = yield* fs
            .readFileStringSafe(file)
            .pipe(Effect.orElseSucceed((): string | undefined => undefined));
          if (content === undefined || content === "") continue;

          const parsed = SkillFile.parse(root, file, content);
          if (parsed._tag === "Parsed") names.set(parsed.skill.id, parsed.skill.name);
        }
      });
    for (const root of [...found.claude, ...found.agents]) {
      const resolved = yield* Effect.option(fs.realPath(join(root, "skills")));
      if (Option.isSome(resolved)) yield* collect(resolved.value);
    }
    const directories = [
      ...(found.global === undefined ? [] : [found.global]),
      ...found.project.map((entry) => entry.path),
    ];
    for (const folder of new Set(
      directories.flatMap((dir) => [join(dir, "skill"), join(dir, "skills")]),
    )) {
      yield* collect(folder);
    }

    return [...names.values()];
  });

  return Effect.runPromise(
    program.pipe(
      Effect.provide(LayerNode.compile(FSUtil.node)),
      Effect.provideService(
        Global.Service,
        Global.make({ home: roots.userHome, config: join(roots.userHome, ".config", "opencode") }),
      ),
      Effect.provideService(Location.Service, location),
    ),
  );
}

// Bytes are decoded as the harness's own file system decodes them: a byte order mark is stripped, so a file holding
// one alone is empty and skipped, keeping an earlier skill of the same id; one before a valid header parses.
test("a byte order mark is stripped as the harness strips it: a mark-only skill file is skipped and a marked header parses, on both placements and as the vendor does", async () => {
  using place = planted();
  plantSkill(join(place.userHome, ".agents", "skills"), "shared", "Earlier");
  const team = join(place.root, "team");
  const app = join(team, "app");
  mkdirSync(app, { recursive: true });
  mkdirSync(join(team, ".agents", "skills", "shared"), { recursive: true });
  writeFileSync(
    join(team, ".agents", "skills", "shared", "SKILL.md"),
    Buffer.from([0xef, 0xbb, 0xbf]),
  );
  mkdirSync(join(team, ".agents", "skills", "marked"), { recursive: true });
  writeFileSync(
    join(team, ".agents", "skills", "marked", "SKILL.md"),
    "\uFEFF---\nname: Marked\ndescription: Marks Marked\n---\n\nSay Marked.\n",
  );

  const roots = { home: place.home, userHome: place.userHome, workspace: app };
  await using both = await layBoth(roots);
  for (const placement of [both.caller, both.sandbox]) {
    const skills = skillsOf(placement, []);
    expect(skills.get("shared")?.name).toBe("Earlier");
    expect(skills.get("marked")?.name).toBe("Marked");
  }
  const vendor = await vendorNamesOnHost(roots);
  expect(vendor).toContain("Earlier");
  expect(vendor).toContain("Marked");
});

// The launch declares each root from the directory the discovery reached behind it over the view, never from a
// second resolution of its spelling against this host: a root linking into the claim resolves through the tree
// bound there, so the fence binds what the derive read, where the host's own directory at that spelling leads to
// other skills (which the vendor on this host, with no tree at the claim, lists).
test("a root linking into the workspace is declared from the directory the tree holds behind it and lists the tree's skills on this host, not the host's at that spelling; the plan refuses the linked root", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  const tree = join(place.root, "tree");
  const first = join(place.root, "first");
  const second = join(place.root, "second");
  plantSkill(first, "which", "First");
  plantSkill(second, "which", "Second");
  mkdirSync(app, { recursive: true });
  symlinkSync(second, join(app, "packs"));
  mkdirSync(tree);
  symlinkSync(first, join(tree, "packs"));
  linkAt(join(team, ".agents", "skills"), join(app, "packs"));

  const roots = { home: place.home, userHome: place.userHome, workspace: app, tree };
  const caller = placementOf(roots);
  expect(ancestorSkillRoots(caller)).toEqual([
    { at: join(team, ".agents", "skills"), from: realpathSync.native(first) },
  ]);
  const names = namesOf(skillsOf(caller, []));
  expect(names).toContain("First");
  expect(names).not.toContain("Second");
  expect(await vendorNamesOnHost(roots)).toContain("Second");
  // The root is a link under the claim's entry, which the fence's plan refuses, so a check refuses the claim rather
  // than bind either directory there.
  await expect(layBoth(roots)).rejects.toThrow(
    `${join(team, ".agents", "skills")} ${LINK_OUTSIDE}`,
  );
});

// The project root over the view is the harness's resolve's: a repository's `.git` above the claim makes that
// repository the project, and its file above the claim is quoted on this host. The CLI refuses a workspace inside
// a repository before either side runs (sandbox/process/placement.ts checkRepository); a sandbox laid over one by
// hand has the repository's files the walk read bound under a fresh directory, a git state the derive refuses by
// name.
test("an enclosing repository is the project root, its file above the claim quoted on this host; a sandbox laid over it refuses by name", async () => {
  using place = planted();
  const repo = join(place.root, "repo");
  const app = join(repo, "app");
  const tree = join(place.root, "tree");
  mkdirSync(app, { recursive: true });
  mkdirSync(tree);
  outputFileSync(join(repo, "AGENTS.md"), "repo rules\n");
  const roots = { home: place.home, userHome: place.userHome, workspace: app, tree };
  initRepository(repo, place.userHome);
  expect(instructionBlockOf(placementOf(roots))).toContain(
    `Instructions from: ${repo}/AGENTS.md\nrepo rules\n`,
  );

  await using both = await layBoth(roots);
  expect(() => instructionBlockOf(both.sandbox)).toThrow(
    "a git repository state the derive does not model",
  );
});

// Over an image's blank root the fence's binds alone stand, as the opener tables them for a container (`mountTable`
// and the laid tree): a skill root the launch declared is bound and read, the user home's roots are the laid copy's,
// and the global instruction file is quoted from that copy.
test("a skill reachable only through an image bind is read by the image placement the opener lays for a container, beside the laid home's own", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  mkdirSync(app, { recursive: true });
  plantSkill(join(team, ".agents", "skills"), "declared", "Declared");
  plantSkill(join(place.userHome, ".agents", "skills"), "homely", "Homely");

  const caller = placementOf({ home: place.home, userHome: place.userHome, workspace: app });
  await using laid = await laySandbox(caller, true, containers[0] as FenceBackend);
  expect(laid.placement.mounts?.base).toBe("image");
  const names = namesOf(skillsOf(laid.placement, []));
  expect(names).toContain("Declared");
  expect(names).toContain("Homely");
  expect(instructionBlockOf(laid.placement)).toContain(
    `Instructions from: ${laid.placement.userHome}/.config/opencode/AGENTS.md\n${MEMORY}`,
  );
});

// Every git path the derive renders or hashes is spelled as the fenced git reaches it: the repository layer reads
// the `.git` at the host place behind the marker's directory, and the work tree it finds there is that directory,
// the claim, whatever the laid tree's host path, so the sandbox's derive names the claim and reads the tree's own
// instruction file there. The project id digests the same root. Claims shorter and longer than the sandbox's root
// path are the controls that no spelling's length decides it.
test("a repository in the laid tree names the claim as its root on the sandbox placement, whatever the claim's length, and the project id digests the claim", async () => {
  using place = planted();
  const short = join(place.root.slice(0, place.root.indexOf("/", 1)), "s");
  const tree = join(place.root, "tree");
  mkdirSync(tree);
  outputFileSync(join(tree, "AGENTS.md"), "tree rules\n");
  initRepository(tree, place.userHome);

  // A claim of 14, 28 and 44 characters against a sandbox root of about 28: shorter, as long, and longer.
  const lengths = [14, 28, 44].map((length) => `/tmp/${"c".repeat(length - 5)}`);
  for (const claim of [short, join(place.root, "a", "long", "claimed", "path"), ...lengths]) {
    const roots = { home: place.home, userHome: place.userHome, workspace: claim, tree };
    await using both = await layBoth(roots);
    for (const [side, placement] of Object.entries({
      caller: both.caller,
      sandbox: both.sandbox,
    })) {
      const project = discoveryOf(viewOf(placement), placement, environmentOf(placement)).project;
      expect([side, project.root, project.vcs]).toEqual([side, claim, "git"]);
      expect([side, instructionBlockOf(placement)]).toEqual([
        side,
        expect.stringContaining(`Instructions from: ${claim}/AGENTS.md\ntree rules\n`),
      ]);
      expect([side, projectIdOf(resolvedProject(placement))]).toEqual([
        side,
        Hash.fast(`directory:${claim}`),
      ]);
    }
  }
});

// `core.worktree` placing the work tree above the tree is a state the fence does not carry where it shows the tree
// at the claim (git inside resolves the setting from the claim's `.git`, not from the tree's host place): the
// derive refuses it by the `.git` on this host's placement and the sandbox's alike, pointing at the live run, while
// the launch's walk declares the host's skill roots and lays the sandbox, so that run runs. Read where the tree
// stands, the repository composes with the configured work tree as its top, as git's own discovery takes it.
test("a core.worktree above the tree is refused by name where a fence shows the tree at the claim, composes where the tree stands, and the launch still lays the sandbox", async () => {
  using place = planted();
  const team = join(place.root, "team");
  const app = join(team, "app");
  const tree = join(place.root, "tree");
  mkdirSync(app, { recursive: true });
  mkdirSync(tree);
  outputFileSync(join(tree, "AGENTS.md"), "tree rules\n");
  initRepository(tree, place.userHome);
  git(tree, place.userHome, ["config", "core.worktree", "../.."]);
  // The `.git` is named as the view spells it on either placement: the tree stands at the claim, so it is the
  // claim's own; the work tree it places is the one the layer resolved from the tree's own place (the sandbox's
  // laid copy on that side), named as the host spells it.
  const messageAt = (placement: Placement): string =>
    `${join(app, ".git")} places its work tree at ${realpathSync(dirname(placement.tree))}, not the tree the fence shows at ${app}, a git repository state the derive does not model (GAPS git-modelled); run with --live`;

  const roots = { home: place.home, userHome: place.userHome, workspace: app, tree };
  expect(ancestorSkillRoots(placementOf(roots))).toEqual([]);
  await using both = await layBoth(roots);
  for (const [side, placement] of Object.entries({ caller: both.caller, sandbox: both.sandbox })) {
    const refused = (): string => {
      try {
        return `no refusal: ${JSON.stringify(discoveryOf(viewOf(placement), placement, environmentOf(placement)).project)}`;
      } catch (error) {
        return (error as Error).message;
      }
    };
    expect([side, refused()]).toEqual([side, messageAt(placement)]);
  }

  const standing = resolvedProject({ workspace: tree, tree, userHome: place.userHome });
  expect([standing.vcs, standing.root]).toEqual(["git", realpathSync(place.root)]);
});

// A fence may bind one source twice: at its own place (a layered lower, read-only) and at the claim's parent. The
// fenced git reaches a linked worktree's main checkout through its gitfile's absolute spelling, the bind at the
// source's own place, whatever other bind carries the same source (worktree.c get_main_worktree over the common
// directory the gitfile names), so the project's canonical directory is that spelling, not the moved one.
test("a linked work tree whose main checkout is bound both at its own place and under the claim's parent names the main checkout as its gitfile spells it", async () => {
  using place = planted();
  const checkout = join(place.root, "a", "checkout", "with", "a", "long", "path");
  const linked = join(place.root, "linked");
  mkdirSync(checkout, { recursive: true });
  initRepository(checkout, place.userHome);
  git(checkout, place.userHome, ["commit", "-q", "--allow-empty", "-m", "one"]);
  git(checkout, place.userHome, ["worktree", "add", "-q", linked]);
  outputFileSync(join(linked, "AGENTS.md"), "linked rules\n");
  const parent = place.root.slice(0, place.root.indexOf("/", 1));
  const claim = join(parent, "p");
  const moved = join(parent, "main");
  const placement: Placement = {
    home: place.home,
    userHome: place.userHome,
    workspace: claim,
    tree: linked,
    mounts: {
      base: "host",
      fresh: [parent],
      binds: [
        { from: checkout, at: checkout },
        { from: checkout, at: moved },
      ],
    },
  };

  const { project } = discoveryOf(viewOf(placement), placement, environmentOf(placement));
  expect(project.vcs === "git" ? [project.root, project.git.main] : project).toEqual([
    claim,
    checkout,
  ]);
  expect(moved).not.toBe(checkout);
  expect(instructionBlockOf(placement)).toContain(
    `Instructions from: ${claim}/AGENTS.md\nlinked rules\n`,
  );
});
