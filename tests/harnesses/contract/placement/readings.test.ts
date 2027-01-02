// The list a caller holds a laid placement against (`readingsOf`) is each plug-in's two lists joined, and nothing
// holds those lists to what the derive reads but this file: each plug-in's derive runs over laid placements while
// every path the contract's resolver is asked for is recorded, and what it asked for, each collapsed to the listed
// entry it falls under, is held to the list. Every read is listed, wherever it lies; every listed entry under the
// workspace or elsewhere is read, over layouts where one has a fallback file, since the fallback is read only where
// its file is absent, and under two arrangements, the roots beside each other and the workspace under the user
// home, since the walks above the workspace read the user home's own files in the second. A listed home entry may
// go unread by the derive: the list is what the fence lays for the live run, which reads the example's tools file
// where the derive clones the profile's tools, and git's files, which src/git reads outside the resolver and the
// plug-ins' own tests pin; every other home entry is read. Dropping one entry a derive reads, or listing an entry
// nothing reads, turns the test red.
//
// Declared apart: the roots themselves and the directories above them, the run's temp directory, the repository
// markers the walks probe, a session transcript the derive reads beside the memory file, and the one probe the
// vendor's discovery makes of a user-home file the derive never reads and the fence never lays (opencode's
// `opencode.jsonc` beside its configuration).
//
// The same list is held to the fence's mount table and to each plug-in's `read-paths` row on its gaps page;
// antigravity's `rule-locations` row is held to it in its own config test.
import { expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { uniq } from "es-toolkit";
import { userGitPaths } from "../../../../src/git/config.ts";
import type { Harness } from "../../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES } from "../../../../src/harnesses/contract/harness/registry.ts";
import {
  placementOf,
  type ReadingRoots,
  readingsOf,
  spelledPlacement,
} from "../../../../src/harnesses/contract/placement/readings.ts";
import type { Placement, Reading } from "../../../../src/harnesses/contract/records/records.ts";
import * as resolver from "../../../../src/harnesses/contract/view/resolve.ts";
import { deriveRequest as exampleDerive } from "../../../../src/harnesses/example/request/request.ts";
import { placementMounts, planFor, treesFor } from "../../../../src/sandbox/fence/select/plan.ts";
import type { FenceMounts } from "../../../../src/sandbox/fence/select/records.ts";
import { laidHomes } from "../../../../src/sandbox/process/home.ts";
import { within } from "../../../../src/shared/paths.ts";
import { ownProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { gapsPage, SPAN, settledRowOf } from "../../../helpers/repo/gaps_rows.ts";
import {
  requestFor as antigravityRequest,
  emptyDocument,
  filledFor,
  profileFixture,
  SAY_HELLO,
} from "../../antigravity/harness/shared.ts";
import {
  derive as claudeCodeDerive,
  foreignDocument,
  unplaced,
} from "../../claude-code/harness/fixtures.ts";
import { PROFILE as CODEX_PROFILE, readFixtureDocument } from "../../codex/harness/fixtures.ts";
import { requestFor as codexRequest, RECORDED } from "../../codex/request/helpers.ts";
import { exampleProfile, sessionWith } from "../../example/harness/fixtures.ts";
import { fixtureDocument } from "../../opencode/harness/store.ts";
import { derive as opencodeDerive } from "../../opencode/request/derive/helpers.ts";

setDefaultTimeout(STORE_CAP);

const TURN = { type: "user", text: "Next." } as const;

const SKILL = "---\nname: example-skill\ndescription: Says example.\n---\n\nSay example.\n";

const AGENT = "---\nname: example-agent\ndescription: Answers briefly.\n---\n\nBe brief.\n";

const RULE = "# Rule\n\nAnswer in one line.\n";

const GIT_CONFIG = "[user]\n\tname = Example User\n";

// A JSON string a `{file:}` token substitutes into a configuration's `$schema`, the one key a project file may set.
const SCHEMA_TEXT = '"https://example.com/schema"\n';

/** The files one layout lays, each by its path under `workspace/`, `user/`, `parent/` (the workspace's parent) or `root/` (the scratch root), and the text it holds (a folder laid empty ends with a separator). */
type Layout = Readonly<Record<string, string>>;

/** A run's two roots, the scratch root both lie under, and the directory beside them a temp slot may take. */
interface Roots extends ReadingRoots {
  readonly root: string;
  readonly temp: string;
}

/** One plug-in under the control: its layouts, each over the run's roots, its derive over a placement, and the home entries the derive leaves to the live run. */
interface Case {
  readonly layouts: readonly ((roots: Roots) => Layout)[];
  readonly derive: (placement: Placement, roots: Roots) => Promise<unknown>;
  readonly unread: readonly string[];
}

/** A reading as one string, its home then its path, an elsewhere path's scratch root spelled alike across runs, and its kind in parentheses where it names a listed entry. */
type Listed = `${Reading["home"]}:${string}`;

// What each run's scratch root is spelled as in a key, so the runs' elsewhere entries compare.
const SCRATCH = "{scratch}";

/** How the two roots stand: beside each other under the scratch root, or the workspace under the user home. */
type Arrangement = "beside" | "nested";

const ARRANGEMENTS: readonly Arrangement[] = ["beside", "nested"];

// A skill folder with its SKILL.md, under `root`.
function skill(root: string, name: string): Layout {
  return { [join(root, name, "SKILL.md")]: SKILL };
}

// The example reads the workspace's AGENTS.md and the home's hooks file; the tools file is the live run's alone.
const EXAMPLE: Case = {
  layouts: [() => ({ "workspace/AGENTS.md": RULE })],
  derive: async (placement) =>
    exampleDerive(sessionWith([]), ownProfile(exampleProfile()), TURN, placement, {}),
  unread: [".example/tools.json"],
};

// The two project files, the fallback on its own, every folder and file the walks read, and the user home's own
// CLAUDE.md, an ancestor's instruction file under the nested arrangement; the rules folders and the two unmeasured
// files are probed on every derive and refuse when present, so none is laid.
const CLAUDE_CODE: Case = {
  layouts: [
    () => ({
      "workspace/CLAUDE.md": RULE,
      "workspace/.claude/CLAUDE.md": RULE,
      ...skill("workspace/.claude/skills", "one"),
      "workspace/.claude/agents/one.md": AGENT,
      "workspace/.claude/settings.json": "{}\n",
      "workspace/.claude/settings.local.json": "{}\n",
      "workspace/.mcp.json": "{}\n",
      "user/CLAUDE.md": RULE,
      "user/.claude/CLAUDE.md": RULE,
      ...skill("user/.claude/skills", "two"),
      "user/.claude/agents/two.md": AGENT,
      "user/.claude/settings.json": "{}\n",
      "user/.claude.json": "{}\n",
      "user/.gitconfig": GIT_CONFIG,
    }),
    () => ({ "workspace/AGENTS.md": RULE }),
  ],
  derive: async (placement) => claudeCodeDerive(unplaced(foreignDocument()), TURN, placement, {}),
  unread: [],
};

// The override and the plain file, the project layer (trusted through the home's projects table, so its hooks file
// is read), the two skill roots on each side, and a compaction prompt file named by an absolute path under the
// workspace; an empty hooks file names no run.
const CODEX: Case = {
  layouts: [
    ({ workspace }) => ({
      "workspace/AGENTS.override.md": RULE,
      "workspace/.codex/config.toml": "",
      "workspace/.codex/hooks.json": "{}\n",
      "workspace/compact.md": "Example compaction prompt.\n",
      ...skill("workspace/.codex/skills", "one"),
      ...skill("workspace/.agents/skills", "two"),
      "user/.codex/AGENTS.override.md": RULE,
      "user/.codex/config.toml": [
        `experimental_compact_prompt_file = ${JSON.stringify(join(workspace, "compact.md"))}`,
        `[projects.${JSON.stringify(workspace)}]`,
        'trust_level = "trusted"',
        "",
      ].join("\n"),
      "user/.codex/hooks.json": "{}\n",
      "user/.codex/installation_id": "00000000-0000-4000-8000-000000000000\n",
      ...skill("user/.codex/skills", "three"),
      ...skill("user/.agents/skills", "four"),
      "user/.gitconfig": GIT_CONFIG,
    }),
    () => ({ "workspace/AGENTS.md": RULE, "user/.codex/AGENTS.md": RULE }),
  ],
  derive: async (placement) =>
    codexRequest(
      await readFixtureDocument("text-turn.jsonl"),
      CODEX_PROFILE,
      TURN,
      placement,
      RECORDED,
    ),
  unread: [],
};

// The instruction file and its fallback on each side, the configuration by each of the vendor's names at the
// workspace and under its project folder, a `{file:}` token in each project file (one relative, one under the
// home), a token the user home's configuration reads as spelled, and every skill root.
const OPENCODE: Case = {
  layouts: [
    ({ root }) => ({
      "workspace/AGENTS.md": RULE,
      "workspace/opencode.json": '{ "$schema": {file:team.txt} }\n',
      "workspace/team.txt": SCHEMA_TEXT,
      "workspace/.opencode/opencode.json": '{ "$schema": {file:~/model.txt} }\n',
      "user/model.txt": SCHEMA_TEXT,
      ...skill("workspace/.opencode/skill", "one"),
      ...skill("workspace/.opencode/skills", "two"),
      ...skill("workspace/.claude/skills", "three"),
      ...skill("workspace/.agents/skills", "four"),
      "user/.config/opencode/AGENTS.md": RULE,
      "user/.config/opencode/opencode.json": JSON.stringify({
        providers: {
          "my-gateway": {
            package: "@ai-sdk/anthropic",
            headers: { "X-Team": `{file:${join(root, "team-header.txt")}}` },
          },
        },
      }),
      "root/team-header.txt": "example-team\n",
      ...skill("user/.config/opencode/skill", "five"),
      ...skill("user/.config/opencode/skills", "six"),
      ...skill("user/.claude/skills", "seven"),
      ...skill("user/.agents/skills", "eight"),
      "user/.gitconfig": GIT_CONFIG,
    }),
    () => ({
      "workspace/CLAUDE.md": RULE,
      "workspace/opencode.jsonc": "{}\n",
      "workspace/.opencode/opencode.jsonc": "{}\n",
      "user/.claude/CLAUDE.md": RULE,
    }),
  ],
  derive: async (placement, roots) =>
    opencodeDerive(await fixtureDocument(), TURN, {
      home: placement.home,
      userHome: placement.userHome,
      workspace: placement.workspace,
      temp: roots.temp,
    }),
  unread: [],
};

// Every rule file, rule folder and skill root of the root and of the personal folder the repository config names,
// the four customization folder spellings at each (their manifests and run files read only where the folder
// stands; the run files empty, naming no run), a rule folder with a kept and an excluded nested item, a skill folder
// and a plug-in folder the manifests name, and the home's own; the home's rules.json and skills.json stay unlaid,
// as the `rule-locations` row says. The second layout names a personal folder beside the workspace, outside it.
const ANTIGRAVITY: Case = {
  layouts: [
    () => ({
      "workspace/AGENTS.md": RULE,
      "workspace/GEMINI.md": RULE,
      "workspace/.agents/AGENTS.md": RULE,
      "workspace/.agents/GEMINI.md": RULE,
      "workspace/.agent/rules/a.md": RULE,
      "workspace/.agents/rules/b.md": RULE,
      ...skill("workspace/.agent/skills", "one"),
      ...skill("workspace/.agents/skills", "two"),
      "workspace/.agents/rules.json":
        '{"entries": [{"path": "team-rules", "include_only": ["r", "nested/kept", "nested/gone"], "exclude": ["gone"]}]}\n',
      "workspace/team-rules/r.md": RULE,
      "workspace/team-rules/nested/kept.md": RULE,
      "workspace/.agents/skills.json": '{"entries": [{"path": "tools"}]}\n',
      ...skill("workspace/tools", "named"),
      "workspace/.agents/plugins.json": '{"entries": [{"path": "plugs"}]}\n',
      "workspace/plugs/": "",
      "workspace/.agents/hooks.json": "{}\n",
      "workspace/.agents/mcp_config.json": "{}\n",
      "workspace/.agents/plugins/alpha/": "",
      "workspace/_agents/": "",
      "workspace/_agent/": "",
      "workspace/.gemini/config.json": '{"personal_customization_dir": ".gemini/users/example"}\n',
      "workspace/.gemini/users/example/AGENTS.md": RULE,
      "workspace/.gemini/users/example/.agents/rules/c.md": RULE,
      ...skill("workspace/.gemini/users/example/.agents/skills", "three"),
      "workspace/.gemini/users/example/.agent/": "",
      "workspace/.gemini/users/example/_agents/": "",
      "workspace/.gemini/users/example/_agent/": "",
      "user/.gemini/AGENTS.md": RULE,
      "user/.gemini/GEMINI.md": RULE,
      "user/.gemini/config/AGENTS.md": RULE,
      "user/.gemini/config/GEMINI.md": RULE,
      "user/.gemini/config/rules/d.md": RULE,
      ...skill("user/.gemini/antigravity-cli/skills", "four"),
      ...skill("user/.gemini/skills", "five"),
      ...skill("user/.gemini/config/skills", "six"),
      ...skill("user/.agents/skills", "seven"),
      "user/.gemini/config/hooks.json": "{}\n",
      "user/.gemini/config/mcp_config.json": "{}\n",
    }),
    () => ({
      "workspace/.gemini/config.json": '{"personal_customization_dir": "../shared"}\n',
      "parent/shared/AGENTS.md": RULE,
      "parent/shared/.agents/rules/e.md": RULE,
    }),
  ],
  derive: async (placement) => {
    const { profile, values } = filledFor(profileFixture(), emptyDocument(), placement);

    return antigravityRequest(emptyDocument(), profile, SAY_HELLO, placement, values);
  },
  unread: [],
};

const CASES: Readonly<Record<string, Case>> = {
  example: EXAMPLE,
  "claude-code": CLAUDE_CODE,
  codex: CODEX,
  opencode: OPENCODE,
  antigravity: ANTIGRAVITY,
};

// The probe the vendor's discovery makes beside opencode's configuration, of a file the derive never reads and the
// fence never lays.
const UNREAD_PROBES: readonly Listed[] = ["user:.config/opencode/opencode.jsonc"];

/** The example placement each gaps page's `read-paths` row spells its list for. */
const EXAMPLE_ROOTS: ReadingRoots = {
  workspace: "/home/example/project",
  userHome: "/home/example",
};

// The claim a run in the mount table makes, under an entry the fence makes fresh.
const CLAIM = "/w/team/app";

function caseOf(plugin: Harness): Case {
  const item = CASES[plugin.name];
  if (item === undefined) throw new Error(`${plugin.name} has no layouts under the control`);

  return item;
}

// The two roots under the scratch `root`, by arrangement.
function rootsOf(root: string, arrangement: Arrangement): Roots {
  const userHome = join(root, "user");
  const workspace = arrangement === "beside" ? join(root, "workspace") : join(userHome, "project");

  return { root, workspace, userHome, temp: join(root, "temp") };
}

// A layout laid over `roots`: each key's first name picks its directory, a key ending in a separator an empty folder.
function laid(roots: Roots, layout: Layout): void {
  mkdirSync(roots.workspace, { recursive: true });
  mkdirSync(roots.userHome, { recursive: true });
  const bases: Readonly<Record<string, string>> = {
    workspace: roots.workspace,
    user: roots.userHome,
    parent: dirname(roots.workspace),
    root: roots.root,
  };
  for (const [key, text] of Object.entries(layout)) {
    const [head, ...rest] = key.split("/");
    const base = bases[head ?? ""];
    if (base === undefined) throw new Error(`${key} names no directory of the layout`);

    const path = join(base, ...rest);
    if (key.endsWith("/")) mkdirSync(path, { recursive: true });
    else layUnder(base, { [join(...rest)]: text });
  }
}

// `work` run while every path the resolver is asked for is recorded, as asked.
async function asked(work: () => Promise<unknown>): Promise<string[]> {
  const paths: string[] = [];
  const original = resolver.resolvePath;
  using spy = spyOn(resolver, "resolvePath").mockImplementation((path, view, halt) => {
    paths.push(path);

    return original(path, view, halt);
  });
  await work();
  expect(spy).toHaveBeenCalled();

  return uniq(paths);
}

// A path as a reading's string, by where it lies under the placement, the scratch root named alike.
function listedOf(placement: Placement, roots: Roots, path: string): Listed {
  if (within(placement.workspace, path)) {
    return `workspace:${relative(placement.workspace, path)}`;
  }
  if (within(placement.userHome, path)) return `user:${relative(placement.userHome, path)}`;
  if (path === roots.root || within(roots.root, path)) {
    return `elsewhere:${join(SCRATCH, relative(roots.root, path))}`;
  }

  return `elsewhere:${path}`;
}

// A reading's absolute place under the placement.
function placeOf(placement: Placement, reading: Reading): string {
  if (reading.home === "elsewhere") return reading.path;

  return join(
    reading.home === "workspace" ? placement.workspace : placement.userHome,
    reading.path,
  );
}

// Whether a path asked for is a read the list does not answer for: a root or a directory above one, the run's temp
// directory, a repository marker at any depth, a session transcript beside the memory file's folder, or the one
// probe of a file nothing reads.
function apart(plugin: Harness, placement: Placement, roots: Roots, path: string): boolean {
  const name = path.split(sep).at(-1) ?? "";
  const above = [placement.workspace, placement.userHome].some(
    (root) => root === path || within(path, root),
  );
  if (above || path === roots.temp || within(roots.temp, path)) return true;
  if (plugin.repositoryMarkers.some((marker) => marker.name === name)) return true;
  if (UNREAD_PROBES.includes(listedOf(placement, roots, path))) return true;

  return (
    plugin.name === "claude-code" &&
    within(join(placement.home, "projects"), path) &&
    !name.endsWith(".md")
  );
}

// The kinds whose entry is a directory the derive reads whole, so a read under it is the entry's; every other
// entry answers for its own path alone (a folder listed as a config file answers for its stat, not for the files
// under it, which are listed apart).
const READ_WHOLE: ReadonlySet<Reading["kind"]> = new Set([
  "rule root",
  "skill root",
  "agent folder",
]);

// Whether `path` is answered for by the listed reading at `place`: equal to it, under it where the entry is read
// whole, or above it on the way down to it.
function answers(reading: Reading, place: string, path: string): boolean {
  return (
    place === path || (READ_WHOLE.has(reading.kind) && within(place, path)) || within(path, place)
  );
}

// Whether a read of `path` covers the listed reading at `place`: the entry itself, or a read under an entry read whole.
function covers(reading: Reading, place: string, path: string): boolean {
  return place === path || (READ_WHOLE.has(reading.kind) && within(place, path));
}

/** One run's reading: the entries its list holds, those of them the derive read, what it read beyond the list, and the home entries read outside the resolver. */
interface Run {
  readonly listed: Listed[];
  readonly covered: Listed[];
  readonly stray: Listed[];
  readonly unread: Listed[];
}

// One layout laid under a fresh root in `arrangement` and derived over, every path asked for collapsed to the
// listed entries; the git files git reads outside the resolver and the case's own unread entries named apart.
async function run(
  plugin: Harness,
  item: Case,
  layout: (roots: Roots) => Layout,
  arrangement: Arrangement,
): Promise<Run> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-readings-"));
  const roots = rootsOf(realpathSync(scratch.path), arrangement);
  laid(roots, layout(roots));
  const placement = placementOf(plugin, roots);
  const readings = readingsOf(plugin, placement);
  const places = new Map(
    readings.map((reading) => {
      const place = placeOf(placement, reading);
      const key: Listed = `${listedOf(placement, roots, place)} (${reading.kind})`;

      return [key, { reading, place }] as const;
    }),
  );
  const listed = [...places.keys()];

  const covered = new Set<Listed>();
  const stray: Listed[] = [];
  for (const path of await asked(() => item.derive(placement, roots))) {
    if (apart(plugin, placement, roots, path)) continue;

    const hits = [...places].filter(([, { reading, place }]) => answers(reading, place, path));
    if (hits.length === 0) stray.push(listedOf(placement, roots, path));
    for (const [entry, { reading, place }] of hits) {
      if (covers(reading, place, path)) covered.add(entry);
    }
  }
  const unread: Listed[] = [
    ...userGitPaths(placement.userHome).map((path): Listed => `user:${path} (config file)`),
    ...item.unread.map((path): Listed => `user:${path} (config file)`),
  ];

  return { listed, covered: [...covered], stray, unread };
}

test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s: every path its derive asks the resolver for is a listed reading, and every listed reading is asked for, the home entries the live run alone reads apart",
  async (_name, plugin) => {
    const item = caseOf(plugin);
    const runs: Run[] = [];
    for (const arrangement of ARRANGEMENTS) {
      for (const layout of item.layouts) runs.push(await run(plugin, item, layout, arrangement));
    }

    const listed = uniq(runs.flatMap((one) => one.listed)).sort();
    const covered = uniq(runs.flatMap((one) => one.covered)).sort();
    const unread = new Set(runs.flatMap((one) => one.unread));

    expect(uniq(runs.flatMap((one) => one.stray)).sort()).toEqual([]);
    expect(covered).toEqual(listed.filter((entry) => !unread.has(entry)));
  },
);

/** The bundle's place under a sandbox root, as `mountsFor` binds it. */
function bundleUnder(root: string): FenceMounts["bundle"] {
  return { from: "/opt/verbatim", at: join(root, "package") };
}

// The table and the list describe one reading from two sides: a live run reads what the table shows it, the derive
// what the list names. Under a fence binding over this host, with the sandbox root under the OS temp directory
// as the sandbox makes it, every listed reading under the workspace or the user home lies where the table shows it
// (under a bind, or in the host's own tree outside every fresh entry), and each bind showing the placement (the
// tree at the claim, the root the homes are laid under where the fence rebinds it) carries at least one listed
// reading. An elsewhere reading is the launch's to declare where it stands (`configuredPaths`), which needs the
// file, so a paths-only table says nothing of it.
test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s: every listed reading lies where the fence's table shows it, and each bind showing the placement carries one",
  (_name, plugin) => {
    const homes = laidHomes("default", plugin.launch.homeUnder);
    const root = dirname(homes.userHome);
    const mounts: FenceMounts = {
      writable: [root],
      readOnly: [],
      configured: [],
      bundle: bundleUnder(root),
    };
    const trees = treesFor("bwrap", mounts);
    const plan = planFor({
      at: CLAIM,
      workspace: { kind: "bind", tree: join(root, "workspace") },
      root,
      needed: trees.needed,
      readOnly: trees.readOnly,
      searched: trees.searched,
      configured: trees.configured,
      fresh: trees.fresh,
    });
    if ("refused" in plan) throw new Error(plan.refused);
    const table = placementMounts("bwrap", CLAIM, plan, mounts);
    if (table === undefined || table.base !== "host") throw new Error("bwrap binds over this host");

    const placement = spelledPlacement(plugin, { workspace: CLAIM, userHome: homes.userHome });
    const places = readingsOf(plugin, placement)
      .filter((reading) => reading.home !== "elsewhere")
      .map((reading) => placeOf(placement, reading));
    const bound = (place: string): boolean =>
      table.binds.some((bind) => bind.at === place || within(bind.at, place));
    const hostsOwn = (place: string): boolean =>
      !table.fresh.some((entry) => entry === place || within(entry, place));
    const showing = table.binds.filter(
      (bind) => bind.at === CLAIM || within(bind.at, homes.userHome),
    );

    expect(places.filter((place) => !bound(place) && !hostsOwn(place))).toEqual([]);
    expect(showing.map((bind) => bind.at)).toContain(CLAIM);
    for (const bind of showing) {
      expect(
        places.some((place) => within(bind.at, place)),
        bind.at,
      ).toBe(true);
    }
  },
);

// The row is the one hand copy of the list a reader of the page gets, so it is held to the export, span for span,
// the workspace's under its first bullet, the user home's under its second, and the elsewhere ones, where the
// placement has any, under a third.
test.each(HARNESSES.map((plugin) => [plugin.name, plugin] as const))(
  "%s: the read-paths row of its gaps page spells the readings over the example placement, in the list's order",
  (_name, plugin) => {
    const row = settledRowOf(gapsPage(plugin.name), plugin.name, "read-paths");
    const spansOf = (text: string): string[] =>
      [...text.matchAll(SPAN)].map((match) => match[1] ?? "");
    const list = readingsOf(plugin, spelledPlacement(plugin, EXAMPLE_ROOTS));
    const under = (home: Reading["home"]): string[] =>
      list.filter((reading) => reading.home === home).map((reading) => reading.path);
    const elsewhere = under("elsewhere");

    expect(row.bullets.map((bullet) => [bullet.opening, spansOf(bullet.text)])).toEqual([
      ["under the workspace:", under("workspace")],
      ["under the user home:", under("user")],
      ...(elsewhere.length === 0 ? [] : [["elsewhere:", elsewhere]]),
    ]);
  },
);
