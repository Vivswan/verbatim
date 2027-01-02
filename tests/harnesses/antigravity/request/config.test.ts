// The derive starts nothing outside the process: a hook whose output enters the first model call, an MCP server, or
// a plug-in the placement names refuses as ExternalRunError before anything is composed, the file and key named and
// --live pointed at, while the same placement without it derives with its rule file quoted. The locations and the
// shapes are the hooks, MCP, plug-ins and discovery pages' (read 2026-12-31), which no probe measured; a reader that
// read the wrong folder, file, event, manifest, or flag would pass every other test and show only as a live diff.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { attempt, attemptAsync } from "es-toolkit";
import { harness } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { launch } from "../../../../src/harnesses/antigravity/launch/launch.ts";
import { externalRuns, readPaths } from "../../../../src/harnesses/antigravity/request/config.ts";
import { AGENTS_DIRS } from "../../../../src/harnesses/antigravity/request/discovery.ts";
import {
  type ExternalRun,
  ExternalRunError,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import { placementOf, readingsOf } from "../../../../src/harnesses/contract/placement/readings.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { withVariable } from "../../../helpers/host/env.ts";
import { layUnder } from "../../../helpers/host/fs.ts";
import { gapsPage, rowsUnder } from "../../../helpers/repo/gaps_rows.ts";
import {
  emptyDocument,
  filledFor,
  profileFixture,
  requestFor,
  withScratch,
} from "../harness/shared.ts";

setDefaultTimeout(STORE_CAP);

const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";
const HANDLER = { type: "command", command: "./scripts/init.sh" };
const GROUP = { matcher: "run_command", hooks: [HANDLER] };
const SERVER = { command: "node", args: ["server.mjs"] };
const MANIFEST = JSON.stringify({ name: "example" });

// A discovery manifest naming one entry, under `folder` (the customization folder, the root's `.agents` by default).
const entryManifest = (entry: object, folder = ".agents"): Record<string, string> => ({
  [`${folder}/plugins.json`]: JSON.stringify({ entries: [entry] }),
});

// A home and a workspace, the workspace holding a rule file, nothing started by either yet.
function placementIn(dir: string): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  layUnder(workspace, { "AGENTS.md": RULES });

  return placedAt(home, workspace);
}

// The derive as the CLI reaches it: the document less what the store refuses (the one drop), then the derivation.
function derive(placement: Placement): Promise<Request> {
  const document = emptyDocument();
  const { profile, values } = filledFor(profileFixture(), document, placement);

  return requestFor(document, profile, { type: "user", text: "Hello." }, placement, values);
}

const keysOf = (runs: readonly ExternalRun[]): (readonly [string, string | undefined])[] =>
  runs.map((run) => [run.kind, run.key]);

const filesOf = (runs: readonly ExternalRun[]): string[] => runs.map((run) => run.file);

test("a hooks.json names a run under SessionStart, PreInvocation, or UserPromptSubmit, at the top level or under a named set, in the home and the four workspace folders; the other events, an empty list, and a missing file name none", async () => {
  await withScratch((dir) => {
    const placement = placementIn(dir);
    expect(externalRuns(placement)).toEqual([]);

    layUnder(placement.workspace, {
      ".agents/hooks.json": JSON.stringify({
        "my-hooks": { PostToolUse: [GROUP], SessionStart: [HANDLER], Stop: [HANDLER] },
        "later-hooks": { PreToolUse: [GROUP], PostInvocation: [HANDLER], PreInvocation: [] },
      }),
    });
    expect(externalRuns(placement)).toEqual([
      {
        kind: "hook",
        file: join(placement.workspace, ".agents", "hooks.json"),
        key: '["my-hooks"].SessionStart',
        effect: expect.stringContaining("before the first model call"),
        row: "external-runs",
      },
    ]);

    layUnder(placement.home, {
      ".gemini/config/hooks.json": JSON.stringify({
        PreInvocation: [HANDLER],
        UserPromptSubmit: [HANDLER],
        PostToolUse: [GROUP],
        SessionStart: { PreInvocation: [HANDLER] },
      }),
    });
    layUnder(placement.workspace, {
      ".agent/hooks.json": JSON.stringify({ a: { SessionStart: [HANDLER] } }),
      "_agents/hooks.json": JSON.stringify({ b: { PreInvocation: [HANDLER] } }),
      "_agent/hooks.json": JSON.stringify({ c: { UserPromptSubmit: [HANDLER] } }),
    });
    const runs = externalRuns(placement);
    expect(keysOf(runs)).toEqual([
      ["hook", "PreInvocation"],
      ["hook", "UserPromptSubmit"],
      ["hook", "SessionStart.PreInvocation"],
      ["hook", '["my-hooks"].SessionStart'],
      ["hook", "a.SessionStart"],
      ["hook", "b.PreInvocation"],
      ["hook", "c.UserPromptSubmit"],
    ]);
    expect(filesOf(runs).slice(0, 4)).toEqual([
      join(placement.home, ".gemini", "config", "hooks.json"),
      join(placement.home, ".gemini", "config", "hooks.json"),
      join(placement.home, ".gemini", "config", "hooks.json"),
      join(placement.workspace, ".agents", "hooks.json"),
    ]);

    for (const folder of [".agents", ".agent", "_agents", "_agent"]) {
      layUnder(placement.workspace, {
        [`${folder}/hooks.json`]: JSON.stringify({
          quiet: { PostToolUse: [GROUP], Stop: [HANDLER] },
        }),
      });
    }
    layUnder(placement.home, {
      ".gemini/config/hooks.json": JSON.stringify({ PreToolUse: [GROUP] }),
    });
    expect(externalRuns(placement)).toEqual([]);

    // A hooks file agy cannot load, not JSON or no object, holds nothing.
    for (const text of ["{ not json", "[]", ""]) {
      layUnder(placement.workspace, { ".agents/hooks.json": text });
      expect(externalRuns(placement), text).toEqual([]);
    }

    // A field of another shape than the hooks page gives refuses by name: an injecting event's handlers at the top
    // level or under a set, and a set's switch.
    const file = join(placement.workspace, ".agents", "hooks.json");
    const malformed: [unknown, string][] = [
      [{ SessionStart: "x" }, "sets SessionStart to no list"],
      [{ my: { SessionStart: {} } }, "sets my.SessionStart to no list"],
      [{ my: { enabled: "no", SessionStart: [HANDLER] } }, "sets my.enabled to no boolean"],
    ];
    for (const [body, said] of malformed) {
      layUnder(placement.workspace, { ".agents/hooks.json": JSON.stringify(body) });
      expect(() => externalRuns(placement), said).toThrow(`${file} ${said}`);
    }
  });
});

test("an mcp_config.json names each server under mcpServers but a disabled one, in the home and in each workspace folder", async () => {
  await withScratch((dir) => {
    const placement = placementIn(dir);
    layUnder(placement.workspace, {
      ".agents/mcp_config.json": JSON.stringify({
        mcpServers: {
          local: SERVER,
          remote: { serverUrl: "https://example.com/mcp/", disabled: true },
        },
      }),
      "_agent/mcp_config.json": JSON.stringify({ mcpServers: { legacy: SERVER } }),
    });
    layUnder(placement.home, {
      ".gemini/config/mcp_config.json": JSON.stringify({ mcpServers: { home: SERVER } }),
    });

    expect(externalRuns(placement)).toEqual([
      {
        kind: "server",
        file: join(placement.home, ".gemini", "config", "mcp_config.json"),
        key: "mcpServers.home",
        effect: expect.stringContaining("a connection no derivation makes"),
        row: "external-runs",
      },
      {
        kind: "server",
        file: join(placement.workspace, ".agents", "mcp_config.json"),
        key: "mcpServers.local",
        effect: expect.stringContaining("a connection no derivation makes"),
        row: "external-runs",
      },
      {
        kind: "server",
        file: join(placement.workspace, "_agent", "mcp_config.json"),
        key: "mcpServers.legacy",
        effect: expect.stringContaining("a connection no derivation makes"),
        row: "external-runs",
      },
    ]);

    layUnder(placement.workspace, {
      ".agents/mcp_config.json": JSON.stringify({
        mcpServers: { local: { ...SERVER, disabled: true } },
      }),
      "_agent/mcp_config.json": JSON.stringify({ mcpServers: {} }),
    });
    layUnder(placement.home, { ".gemini/config/mcp_config.json": JSON.stringify({ other: 1 }) });
    expect(externalRuns(placement)).toEqual([]);

    // A field of another shape than the MCP page gives refuses by name: the map, and an entry's switch.
    const file = join(placement.workspace, ".agents", "mcp_config.json");
    const malformed: [unknown, string][] = [
      [{ mcpServers: ["a"] }, "sets mcpServers to no object"],
      [{ mcpServers: null }, "sets mcpServers to no object"],
      [{ mcpServers: { a: { disabled: "true" } } }, "sets mcpServers.a.disabled to no boolean"],
    ];
    for (const [body, said] of malformed) {
      layUnder(placement.workspace, { ".agents/mcp_config.json": JSON.stringify(body) });
      expect(() => externalRuns(placement), said).toThrow(`${file} ${said}`);
    }
  });
});

test(
  [
    "a plug-in is named by its manifest, the nested one over the root one, under each folder's",
    "plugins directory, through a linked folder, and through a plugins.json entry's folder, single",
    "plug-in, names, and a home path outside the repository adding nothing",
  ].join(" "),
  async () => {
    await withScratch((dir) => {
      const placement = placementIn(dir);
      const plugins = join(placement.workspace, ".agents", "plugins");
      layUnder(placement.workspace, {
        ".agents/plugins/alpha/plugin.json": MANIFEST,
        ".agents/plugins/alpha/.antigravity-plugin/plugin.json": MANIFEST,
        ".agents/plugins/beta/.gemini-plugin/plugin.json": MANIFEST,
        ".agents/plugins/gamma/README.md": "# no manifest\n",
        "_agents/plugins/delta/plugin.json": MANIFEST,
      });
      // A linked folder is followed where it really stays inside the repository and ignored where it leads out (the
      // 1.6.1 and 1.6.4 release notes).
      layUnder(dir, { "outside/linked/plugin.json": MANIFEST });
      layUnder(placement.workspace, { "tools/inner/plugin.json": MANIFEST });
      symlinkSync(join(dir, "outside", "linked"), join(plugins, "linked"));
      symlinkSync(join("..", "..", "tools", "inner"), join(plugins, "inner"));

      expect(filesOf(externalRuns(placement))).toEqual([
        join(plugins, "alpha", ".antigravity-plugin", "plugin.json"),
        join(plugins, "beta", ".gemini-plugin", "plugin.json"),
        join(plugins, "inner", "plugin.json"),
        join(placement.workspace, "_agents", "plugins", "delta", "plugin.json"),
      ]);
      const [first] = externalRuns(placement);
      expect(first).toMatchObject({ kind: "plug-in", row: "external-runs" });
      expect(first?.key).toBeUndefined();

      // A manifest's entries: a folder read under its include names alone, a nested name compared whole, a name in
      // both lists kept; a folder scanned one level deep under its exclude names; a single plug-in folder; a
      // home-relative path outside the repository, which adds nothing (measured on 1.6.7, as for an absolute one); a
      // relative path falling back to the repository root; a missing path; the manifest's own exclude hides a name
      // in every location.
      layUnder(placement.workspace, {
        "tools/plugins/kept/plugin.json": MANIFEST,
        "tools/plugins/both/plugin.json": MANIFEST,
        "tools/plugins/other/plugin.json": MANIFEST,
        "tools/plugins/team/nested/plugin.json": MANIFEST,
        "more/dropped/plugin.json": MANIFEST,
        "more/other/plugin.json": MANIFEST,
        "single/plugin.json": MANIFEST,
        ".agent/plugins.json": JSON.stringify({
          entries: [
            {
              path: "tools/plugins",
              include_only: ["kept", "both", "team/nested/"],
              exclude: ["both"],
            },
            { path: "more", exclude: ["dropped"] },
            { path: "single" },
            { path: "~/shared" },
            { path: "missing" },
          ],
          exclude: ["beta"],
        }),
      });
      layUnder(placement.home, { "shared/plugin.json": MANIFEST });
      expect(filesOf(externalRuns(placement))).toEqual([
        join(plugins, "alpha", ".antigravity-plugin", "plugin.json"),
        join(plugins, "inner", "plugin.json"),
        join(placement.workspace, "tools", "plugins", "kept", "plugin.json"),
        join(placement.workspace, "tools", "plugins", "both", "plugin.json"),
        join(placement.workspace, "tools", "plugins", "team", "nested", "plugin.json"),
        join(placement.workspace, "more", "other", "plugin.json"),
        join(placement.workspace, "single", "plugin.json"),
        join(placement.workspace, "_agents", "plugins", "delta", "plugin.json"),
      ]);

      // A manifest inheriting another refuses by the manifest and the key, after the plug-ins found.
      layUnder(placement.workspace, {
        "_agent/plugins.json": JSON.stringify({
          inherits: [{ path: "~/.gemini/config/plugins.json" }],
        }),
      });
      expect(externalRuns(placement).at(-1)).toEqual({
        kind: "plug-in",
        file: join(placement.workspace, "_agent", "plugins.json"),
        key: "inherits",
        effect: expect.stringContaining("inheriting another"),
        row: "external-runs",
      });

      // A manifest field of another shape than the discovery page's refuses by the manifest and the field, the
      // inherited manifests' paths checked as the entries' are; a single plug-in folder is kept past an empty name.
      const manifest = join(placement.workspace, "_agent", "plugins.json");
      const malformed: [unknown, string][] = [
        [{ entries: [{ nope: true }] }, "leaves entries[0].path unset"],
        [
          { entries: [{ path: "tools", include_only: "kept" }] },
          "sets entries[0].include_only to no list",
        ],
        [{ entries: [{ path: "tools", exclude: [1] }] }, "sets entries[0].exclude[0] to no string"],
        [{ entries: [{ path: "tools" }, "tools"] }, "sets entries[1] to no object"],
        [{ entries: { path: "tools" } }, "sets entries to no list"],
        [{ exclude: "beta" }, "sets exclude to no list"],
        [{ inherits: "~/plugins.json" }, "sets inherits to no list"],
        [{ inherits: [123] }, "sets inherits[0] to no object"],
        [{ inherits: [{}] }, "leaves inherits[0].path unset"],
        [{ inherits: [{ path: 42 }] }, "sets inherits[0].path to no string"],
      ];
      for (const [body, said] of malformed) {
        layUnder(placement.workspace, { "_agent/plugins.json": JSON.stringify(body) });
        expect(() => externalRuns(placement), said).toThrow(`${manifest} ${said}`);
      }
      layUnder(placement.workspace, {
        "solo/plugin.json": MANIFEST,
        "_agent/plugins.json": JSON.stringify({ entries: [{ path: "solo", exclude: [""] }] }),
      });
      expect(filesOf(externalRuns(placement))).toContain(
        join(placement.workspace, "solo", "plugin.json"),
      );
    });
  },
);

// The repository root is the nearest ancestor holding a marker (`REPOSITORY_MARKERS`), a .jj directory here, walked
// on this host for a claimless workspace, which the fence shows as it stands.
test("every directory up to the repository root is read; a relative manifest path stands beside the folder, else at that root; an absolute one, a dot segment resolved, is read where the tree stands; a file named like a folder passed over", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const workspace = join(root, "services", "api");
    layUnder(root, {
      ".jj/repo": "",
      ".agents/hooks.json": JSON.stringify({ root: { PreInvocation: [HANDLER] } }),
      ".agents/plugins/rooted/plugin.json": MANIFEST,
      "tools/one/plugin.json": MANIFEST,
      "shared/other/plugin.json": MANIFEST,
      // The fourth entry spells the workspace with a dot segment, which the workspace resolves away.
      "services/api/.agents/plugins.json": JSON.stringify({
        entries: [
          { path: "tools" },
          { path: "shared" },
          { path: join(workspace, "local") },
          { path: `${workspace}${sep}.${sep}dotted` },
        ],
      }),
      "services/api/shared": "a file, not a folder\n",
      "services/api/local/plugin.json": MANIFEST,
      "services/api/dotted/plugin.json": MANIFEST,
      "services/api/_agent": "a file, not a folder\n",
    });
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace,
      tree: workspace,
    };
    const runs = externalRuns(placement);
    expect(keysOf(runs)).toEqual([
      ["hook", "root.PreInvocation"],
      ["plug-in", undefined],
      ["plug-in", undefined],
      ["plug-in", undefined],
      ["plug-in", undefined],
    ]);
    expect(filesOf(runs)).toEqual([
      join(root, ".agents", "hooks.json"),
      join(root, ".agents", "plugins", "rooted", "plugin.json"),
      join(root, "tools", "one", "plugin.json"),
      join(workspace, "local", "plugin.json"),
      join(workspace, "dotted", "plugin.json"),
    ]);

    // A manifest that is not JSON names no plug-in: agy loads none from it.
    layUnder(workspace, { ".agents/plugins/bad/plugin.json": "{ not json" });
    expect(filesOf(externalRuns(placement))).toEqual(filesOf(runs));
  });
});

// A `~` entry resolves against the home as the fence lays it, under the sandbox's root, where no repository holds
// it (the home view's identities, `holdsIn`), so it names nothing even where this host's user home holds the claim;
// a doubled separator after the prefix changes nothing (measured: stray separators are cleaned).
test("a home-relative manifest entry under the claimed workspace stands where the fence lays the home, outside the repository, and names nothing", async () => {
  await withScratch((dir) => {
    const home = join(dir, "home");
    const workspace = join(home, "project");
    const tree = join(dir, "tree");
    mkdirSync(home, { recursive: true });
    layUnder(tree, {
      "AGENTS.md": RULES,
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: "~/project/tools" }] }),
      "tools/plugin.json": MANIFEST,
    });
    const placement: Placement = { home, userHome: home, workspace, tree };

    expect(filesOf(externalRuns(placement))).toEqual([]);

    // A doubled separator after the home prefix still stands under the home (measured: stray separators are cleaned).
    layUnder(tree, {
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: "~//project/tools" }] }),
    });
    expect(filesOf(externalRuns(placement))).toEqual([]);

    // The laid tree's own host path is a spelling agy never sees, so an entry naming it adds nothing, a trailing
    // separator on the tree changing nothing either way; a relative entry climbing out of the repository adds
    // nothing, as a nested `include_only` item climbing out does (measured on 1.6.7).
    const slashed: Placement = { ...placement, tree: `${tree}/` };
    layUnder(dir, { "outside/plugin.json": MANIFEST });
    layUnder(tree, { "bundle/plugin.json": MANIFEST, "bundle/items/notes.txt": "" });
    for (const entry of [
      { path: join(tree, "tools") },
      { path: "../outside" },
      { path: ".", include_only: ["../outside"] },
      { path: "missing", include_only: ["../tools"] },
      { path: "bundle/items", include_only: ["../"] },
      { path: "bundle/items", include_only: [join(tree, "tools")] },
      { path: "tools", include_only: ["../"] },
    ]) {
      layUnder(tree, { ".agents/plugins.json": JSON.stringify({ entries: [entry] }) });
      expect(filesOf(externalRuns(placement)), entry.path).toEqual([]);
      expect(filesOf(externalRuns(slashed)), entry.path).toEqual([]);
    }
    layUnder(tree, {
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: join(workspace, "tools") }] }),
    });
    expect(filesOf(externalRuns(slashed))).toEqual([join(workspace, "tools", "plugin.json")]);
    // The claim spelled with a doubled separator, and a claim under the tree's own host path, contain the entry.
    for (const spelled of [`${dirname(workspace)}//project`, `${tree}/project`]) {
      layUnder(tree, {
        ".agents/plugins.json": JSON.stringify({ entries: [{ path: `${spelled}/tools` }] }),
      });
      expect(filesOf(externalRuns({ ...placement, workspace: spelled })), spelled).toEqual([
        `${spelled}/tools/plugin.json`,
      ]);
    }

    // A name cleaned to nothing hides nothing: the root's own manifest stays discovered under `exclude: [""]`.
    layUnder(tree, {
      "plugin.json": MANIFEST,
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: ".", exclude: [""] }] }),
    });
    expect(filesOf(externalRuns(placement))).toEqual([join(workspace, "plugin.json")]);
    rmSync(join(tree, "plugin.json"));

    // An empty `include_only` keeps every plug-in under the entry (measured), as an absent one does.
    layUnder(tree, {
      ".agents/plugins.json": JSON.stringify({
        entries: [{ path: "vendor", include_only: [] }],
      }),
      "vendor/addon/plugin.json": MANIFEST,
    });
    expect(filesOf(externalRuns(placement))).toEqual([
      join(workspace, "vendor", "addon", "plugin.json"),
    ]);
  });
});

// agy on the real machine reads the personal folder wherever the root config points, a sibling of the workspace
// included, so a claimed workspace's derive reads it through the placement's view like a claimless one, and the
// launch declares the sibling's files for the fence to bind where they stand, so the fenced run names the same hook
// (GAPS ancestors).
test("a personal folder climbing out of a claimed workspace names the sibling's hook, which the launch declares, as a claimless workspace under the same sibling does", async () => {
  await withScratch((dir) => {
    const project = join(dir, "project");
    const home = join(dir, "home");
    const tree = join(dir, "laid");
    const config = JSON.stringify({ personal_customization_dir: "../sibling" });
    layUnder(project, {
      "sibling/.agents/hooks.json": JSON.stringify({ SessionStart: [HANDLER] }),
      "work/.gemini/config.json": config,
    });
    layUnder(tree, { ".gemini/config.json": config });
    const claimed: Placement = { home, userHome: home, workspace: join(project, "work"), tree };
    const claimless: Placement = {
      home,
      userHome: home,
      workspace: join(project, "work"),
      tree: join(project, "work"),
    };

    expect(keysOf(externalRuns(claimed))).toEqual([["hook", "SessionStart"]]);
    expect(keysOf(externalRuns(claimless))).toEqual([["hook", "SessionStart"]]);
    expect(launch.configuredPaths(claimed).map((bind) => bind.at)).toContain(
      join(project, "sibling", ".agents", "hooks.json"),
    );
  });
});

// A home inside the claim stands under the sandbox's root in the fence, the tree bound whole at the claim, so an
// item crossing into the home names the bound tree's path, which holds nothing of it; a relative entry or item
// leaving the claim and landing on the tree's host spelling names nothing; a claim ending in a dot segment still
// names its folder.
test("a plug-in across a home inside the claim names the bound tree's path and nothing stands there, a path leaving the claim names nothing, and a dotted claim still names its folder", async () => {
  await withScratch((dir) => {
    const claimed = join(dir, "project");
    const tree = join(dir, "tree");
    const home = join(claimed, "home");
    layUnder(home, { ".gemini/config/skills/pack/demo/plugin.json": MANIFEST });
    layUnder(tree, { "vendor/plugin.json": MANIFEST });
    const placement: Placement = { home, userHome: home, workspace: claimed, tree };
    const under = (entries: unknown[], spelled = claimed): string[] => {
      layUnder(tree, { ".agents/plugins.json": JSON.stringify({ entries }) });

      return filesOf(externalRuns({ ...placement, workspace: spelled }));
    };

    const crossing = "home/.gemini/config/skills/pack/demo";
    expect(under([{ path: ".", include_only: [crossing], exclude: ["demo"] }])).toEqual([]);
    expect(under([{ path: "../tree/vendor" }])).toEqual([]);
    expect(under([{ path: ".", include_only: ["../tree/vendor"] }])).toEqual([]);
    layUnder(tree, { "plugin.json": MANIFEST });
    expect(under([{ path: ".", exclude: ["project"] }], `${claimed}/.`)).toEqual([]);
    expect(under([{ path: ".", exclude: ["other"] }], `${claimed}/.`)).toEqual([
      `${claimed}/./plugin.json`,
    ]);
  });
});

// agy opens a workspace through a linked parent where the kernel puts it (the 1.6.4 release notes), so a plug-in of a
// workspace claimed through such a link stands inside its root where both really stand; a confinement judging the
// claim as spelled against the folder resolved would drop every plug-in of the workspace.
test("a workspace claimed through a linked parent keeps its plug-ins, both sides of the confinement resolved in the view", async () => {
  await withScratch((dir) => {
    const actual = join(dir, "actual");
    const alias = join(dir, "alias");
    const tree = join(actual, "project");
    const home = join(dir, "home");
    mkdirSync(home, { recursive: true });
    layUnder(tree, { "AGENTS.md": RULES, ".agents/plugins/demo/plugin.json": MANIFEST });
    symlinkSync("actual", alias);
    const placement: Placement = { home, userHome: home, workspace: join(alias, "project"), tree };

    expect(filesOf(externalRuns(placement))).toEqual([
      join(alias, "project", ".agents", "plugins", "demo", "plugin.json"),
    ]);
  });
});

test("the derive refuses the first run as ExternalRunError, the file and key named and --live pointed at, and the same placement without it derives with the rule file quoted", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir);
    const control = await derive(placement);
    expect(control.system?.[0]?.text).toContain("<user_rules>");
    expect(control.system?.[0]?.text).toContain(RULES.trim());

    const hooks = join(placement.workspace, ".agents", "hooks.json");
    layUnder(placement.workspace, {
      ".agents/hooks.json": JSON.stringify({ "my-hooks": { SessionStart: [HANDLER] } }),
    });
    const [refused] = await attemptAsync(() => derive(placement));
    expect(refused).toBeInstanceOf(ExternalRunError);
    expect((refused as Error).message).toBe(
      `${hooks} sets ["my-hooks"].SessionStart, whose handlers the hooks page says inject steps once the session starts, before the first model call; ` +
        "the derive starts no hook outside the process (GAPS external-runs); run with --live, which leaves it to the harness",
    );

    // A set of events after the first call, and a disabled set of an injecting one, leave the derive to proceed.
    layUnder(placement.workspace, {
      ".agents/hooks.json": JSON.stringify({
        "my-hooks": { Stop: [HANDLER] },
        off: { enabled: false, SessionStart: [HANDLER] },
      }),
    });
    expect((await derive(placement)).system?.[0]?.text).toContain("<user_rules>");

    const plugin = join(placement.workspace, ".agents", "plugins", "alpha", "plugin.json");
    layUnder(placement.workspace, { ".agents/plugins/alpha/plugin.json": MANIFEST });
    const [plugged] = await attemptAsync(() => derive(placement));
    expect(plugged).toBeInstanceOf(ExternalRunError);
    expect((plugged as ExternalRunError).run).toMatchObject({ kind: "plug-in", file: plugin });
    expect((plugged as Error).message).toMatch(
      /^.* a plug-in manifest, .*; the derive starts no plug-in outside the process \(GAPS external-runs\); run with --live, which leaves it to the harness$/,
    );
  });
});

// A repository's personal customization folder (the discovery page: `.gemini/config.json` at the root naming
// `personal_customization_dir`, `{user}` the USER variable, the `.agents` folder inside it read before the
// project's) names runs like any folder, before the project's own; its manifests' relative paths start at the
// repository root; another user's folder, or a config naming no folder, adds nothing.
test("the repository's personal customization folder names its hooks and plug-ins first, {user} read from USER, its manifest paths from the repository root", async () => {
  await withScratch(async (dir) => {
    const root = join(dir, "repo");
    const workspace = join(root, "services", "api");
    const config = join(root, ".gemini", "config.json");
    layUnder(root, {
      ".jj/repo": "",
      ".gemini/config.json": JSON.stringify({ personal_customization_dir: "people/{user}" }),
      "people/alex/.agents/hooks.json": JSON.stringify({ PreInvocation: [HANDLER] }),
      "people/alex/.agents/plugins.json": JSON.stringify({ entries: [{ path: "tools" }] }),
      "people/alex/tools/other/plugin.json": MANIFEST,
      "tools/one/plugin.json": MANIFEST,
      "services/api/.agents/hooks.json": JSON.stringify({ SessionStart: [HANDLER] }),
      "services/api/.agents/mcp_config.json": JSON.stringify({ mcpServers: { docs: SERVER } }),
    });
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace,
      tree: workspace,
    };
    const project: (readonly [string, string | undefined])[] = [
      ["hook", "SessionStart"],
      ["server", "mcpServers.docs"],
    ];
    const runsFor = (user: string) =>
      withVariable("USER", user, async () => externalRuns(placement));

    const runs = await runsFor("alex");
    expect(keysOf(runs)).toEqual([["hook", "PreInvocation"], ...project, ["plug-in", undefined]]);
    expect(filesOf(runs)).toEqual([
      join(root, "people", "alex", ".agents", "hooks.json"),
      join(workspace, ".agents", "hooks.json"),
      join(workspace, ".agents", "mcp_config.json"),
      join(root, "tools", "one", "plugin.json"),
    ]);
    expect(keysOf(await runsFor("sam"))).toEqual(project);
    layUnder(root, { ".gemini/config.json": "{}" });
    expect(keysOf(await runsFor("alex"))).toEqual(project);
    // A folder of another shape refuses by name, as the other files do.
    layUnder(root, { ".gemini/config.json": JSON.stringify({ personal_customization_dir: 1 }) });
    expect(() => externalRuns(placement)).toThrow(
      `${config} sets personal_customization_dir to no string`,
    );
  });
});

// An entry's `exclude` hides a single plug-in under its own name once its manifest is read, which tells it from a
// collection to scan: nothing under it is listed, its metadata folders are no plug-ins of their own, and a
// manifest this process cannot read refuses by name whether the name is excluded or kept. A root can read a
// mode-000 file, so the unreadable half is judged where the read is refused.
test("an excluded single plug-in lists nothing under it once its manifest is read, and a manifest this process cannot read refuses by name, excluded or kept", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = placedAt(join(dir, "home"), root);
    layUnder(root, {
      ".jj/repo": "",
      ...entryManifest({ path: "tools/broken", exclude: ["broken"] }),
      "tools/broken/plugin.json": MANIFEST,
      "tools/broken/.antigravity-plugin/plugin.json": MANIFEST,
      "tools/broken/.gemini-plugin/plugin.json": MANIFEST,
      "tools/broken/examples/plugin.json": MANIFEST,
    });
    expect(externalRuns(placement)).toEqual([]);

    const nested = join(root, "tools", "broken", ".antigravity-plugin", "plugin.json");
    chmodSync(nested, 0o000);
    try {
      if (attempt(() => readFileSync(nested))[0] === null) {
        console.log(
          "the unreadable half of the excluded-manifest test is not judged: this user reads a mode-000 file",
        );

        return;
      }
      for (const entry of [
        { path: "tools/broken", exclude: ["broken"] },
        { path: "tools/broken" },
      ]) {
        layUnder(root, entryManifest(entry));
        expect(() => externalRuns(placement)).toThrow(`${nested} cannot be read (EACCES)`);
      }
    } finally {
      chmodSync(nested, 0o644);
    }
  });
});

// An entry under a folder this process cannot search refuses by the probe whether its own name is excluded or
// kept: the exclusion hides a single plug-in and scans a collection, the read of the manifest tells the two apart,
// and the probe of the location comes before that read. A root can search it, so the test is judged where the
// search is refused.
test("an entry under a folder this process cannot search refuses by the probe, its own name excluded or kept", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const workspace = join(root, "services", "api");
    const placement: Placement = placedAt(join(dir, "home"), workspace);
    layUnder(root, {
      ".jj/repo": "",
      "services/api/private/broken/plugin.json": MANIFEST,
    });
    const sealed = join(workspace, "private");
    chmodSync(sealed, 0o000);
    try {
      const denied = attempt(() => statSync(join(sealed, "broken")))[0] !== null;
      if (!denied) {
        console.log("the sealed-folder test is not judged: this user searches a mode-000 folder");

        return;
      }
      for (const entry of [
        { path: "private/broken/.", exclude: ["broken"] },
        { path: "private/broken/." },
      ]) {
        layUnder(root, entryManifest(entry, "services/api/.agents"));
        expect(() => externalRuns(placement)).toThrow(expect.objectContaining({ code: "EACCES" }));
      }
    } finally {
      chmodSync(sealed, 0o755);
    }
  });
});

// An entry's `exclude` skips the matching items of the folder it scans (the discovery page), so a collection named
// like one of its items is scanned and that item hidden, its own root manifest absent or unloadable (an unloadable
// one leaves it a collection, as `manifestOf` reads it; a loadable one would make it a single plug-in); hidden
// whole under its own name, the collection's other items lost their external-run refusals.
test("a collection named in its own entry's exclude is scanned, the item of that name hidden and the others read, its root manifest unloadable or absent", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = placedAt(join(dir, "home"), root);
    layUnder(root, {
      ".jj/repo": "",
      ...entryManifest({ path: "tools", exclude: ["tools"] }),
      "tools/tools/plugin.json": MANIFEST,
      "tools/good/plugin.json": MANIFEST,
    });
    expect(filesOf(externalRuns(placement))).toEqual([join(root, "tools", "good", "plugin.json")]);

    layUnder(root, { "tools/plugin.json": "{ not json" });
    expect(filesOf(externalRuns(placement))).toEqual([join(root, "tools", "good", "plugin.json")]);
  });
});

// A collection's children are hidden by name before anything is asked of them, so an excluded child that is a link
// under a folder this process cannot search stands in the way of nothing, and the kept children are read; the
// same child kept is refused where it is asked about. A root can search it, so that half is judged where the
// search is refused.
test("an excluded child of a collection is never asked about, so a link under a folder this process cannot search hides nothing else; kept, it refuses", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace: root,
      tree: root,
    };
    layUnder(root, {
      ".jj/repo": "",
      ...entryManifest({ path: "tools", exclude: ["private"] }),
      "tools/plugin.json": "not json",
      "tools/good/plugin.json": MANIFEST,
      "sealed/inner/plugin.json": MANIFEST,
    });
    symlinkSync(join(root, "sealed", "inner"), join(root, "tools", "private"));
    const sealed = join(root, "sealed");
    chmodSync(sealed, 0o000);
    try {
      const denied = attempt(() => statSync(join(sealed, "inner")))[0] !== null;
      expect(filesOf(externalRuns(placement))).toEqual([
        join(root, "tools", "good", "plugin.json"),
      ]);
      layUnder(root, entryManifest({ path: "tools" }));
      if (denied) {
        expect(() => externalRuns(placement)).toThrow(expect.objectContaining({ code: "EACCES" }));
      } else {
        console.log(
          "the kept half of the sealed-link test is not judged: this user searches a mode-000 folder",
        );
      }
    } finally {
      chmodSync(sealed, 0o755);
    }
  });
});

// The standard discovery directory is `plugins/<plug-in folder>/` (the discovery page), no configured entry, so a
// manifest-wide name hides its children one by one and never the directory itself: `plugins` names a child
// folder, not the directory every holder reads.
test("a manifest-wide exclusion named plugins hides a plug-in folder of that name and leaves the standard directory's other plug-ins read", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace: root,
      tree: root,
    };
    layUnder(root, {
      ".jj/repo": "",
      ".agents/plugins.json": JSON.stringify({ exclude: ["plugins"] }),
      ".agents/plugins/plugins/plugin.json": MANIFEST,
      ".agents/plugins/good/plugin.json": MANIFEST,
    });

    expect(filesOf(externalRuns(placement))).toEqual([
      join(root, ".agents", "plugins", "good", "plugin.json"),
    ]);
  });
});

// Under --check the repository is laid under a directory of the sandbox's naming while the harness sees the claim,
// so a single plug-in's own exclusion is judged by the name the harness sees: the laid directory's name hides
// nothing, and the claimed directory's name hides the plug-in, the same answer as where the tree is the workspace.
test("a resolved entry's own exclusion is judged by the claimed name the harness sees, never the laid directory's", async () => {
  await withScratch((dir) => {
    const home = join(dir, "home");
    const workspace = join(dir, "repo");
    const tree = join(dir, "sandbox", "workspace");
    mkdirSync(home, { recursive: true });
    layUnder(tree, {
      ".jj/repo": "",
      ...entryManifest({ path: ".", exclude: ["workspace"] }),
      "plugin.json": MANIFEST,
    });
    const placement: Placement = { home, userHome: home, workspace, tree };

    expect(filesOf(externalRuns(placement))).toEqual([join(workspace, "plugin.json")]);
    layUnder(tree, entryManifest({ path: ".", exclude: ["repo"] }));
    expect(externalRuns(placement)).toEqual([]);
  });
});

// A `.gemini` that is a file at the root names no personal folder, and a personal directory that is the root
// itself counts the root's folder once, as the personal one, so no run is named twice.
test("a .gemini file at the root names no personal folder; a personal directory that is the root counts its folder once", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = placedAt(join(dir, "home"), root);
    layUnder(root, {
      ".jj/repo": "",
      ".gemini": "a file, not a folder\n",
      ".agents/hooks.json": JSON.stringify({ PreInvocation: [HANDLER] }),
    });
    expect(keysOf(externalRuns(placement))).toEqual([["hook", "PreInvocation"]]);

    unlinkSync(join(root, ".gemini"));
    layUnder(root, { ".gemini/config.json": JSON.stringify({ personal_customization_dir: "." }) });
    expect(keysOf(externalRuns(placement))).toEqual([["hook", "PreInvocation"]]);
  });
});

// agy leaves `mcp_config.json` empty in a fresh home at its first start (seen on 1.6.6 by a fenced build), so an
// empty home file holds no server and the derive after a live run proceeds; one naming a server refuses.
test("an empty home mcp_config.json, as agy writes one at its first start, names no server; one naming a server refuses", async () => {
  await withScratch((dir) => {
    const placement = placementIn(dir);
    layUnder(placement.home, { ".gemini/config/mcp_config.json": "" });
    expect(externalRuns(placement)).toEqual([]);
    layUnder(placement.home, {
      ".gemini/config/mcp_config.json": JSON.stringify({ mcpServers: { docs: SERVER } }),
    });
    expect(keysOf(externalRuns(placement))).toEqual([["server", "mcpServers.docs"]]);
  });
});

// The manifest a plug-in folder holds is the first of its locations that is a file holding a JSON object, the
// nested one first (the build-plugins page): a directory in the nested place, or a nested manifest agy cannot load,
// leaves the root one to name the plug-in, and a collection whose own plugin.json agy cannot load is still a
// collection, its loadable child named.
test("a plug-in's manifest is the first loadable one of its locations, and a collection with an unloadable root manifest still lists its children", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace: root,
      tree: root,
    };
    layUnder(root, {
      ".jj/repo": "",
      ".agents/plugins/alpha/.antigravity-plugin/plugin.json/inner": "",
      ".agents/plugins/alpha/plugin.json": MANIFEST,
      ".agents/plugins/beta/.antigravity-plugin/plugin.json": "{ not json",
      ".agents/plugins/beta/plugin.json": "{}",
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: "tools" }] }),
      "tools/plugin.json": "{ not json",
      "tools/good/plugin.json": MANIFEST,
    });
    expect(filesOf(externalRuns(placement))).toEqual([
      join(root, ".agents", "plugins", "alpha", "plugin.json"),
      join(root, ".agents", "plugins", "beta", "plugin.json"),
      join(root, "tools", "good", "plugin.json"),
    ]);
  });
});

// The `rule-locations` row says the home's two manifests go unread and unlaid; a reading listed there would have the
// sandbox lay them and the live prompt hold what the derive's does not, while each standing workspace folder's is
// read, under every spelling.
test("the home manifests the rule-locations row names stay out of the readings: none under the user home, each under each of the four workspace folder spellings that stand", async () => {
  const lists = rowsUnder(gapsPage(harness.name), harness.name);
  const row = [...(lists?.values() ?? [])]
    .flat()
    .find((candidate) => candidate.kind === "rule-locations");
  if (row === undefined) throw new Error("the page has no rule-locations row");
  const manifests = row.spans.filter((span) => span.endsWith(".json"));
  expect(manifests.length).toBeGreaterThan(0);

  await withScratch((dir) => {
    const roots = { workspace: join(dir, "project"), userHome: join(dir, "home") };
    for (const folder of [...AGENTS_DIRS, ".gemini/config"]) {
      mkdirSync(join(roots.workspace, folder), { recursive: true });
      mkdirSync(join(roots.userHome, folder), { recursive: true });
    }
    const list = readingsOf(harness, placementOf(harness, roots));
    const pathsUnder = (home: "workspace" | "user"): string[] =>
      list.filter((reading) => reading.home === home).map((reading) => reading.path);

    expect(pathsUnder("user").filter((path) => manifests.includes(basename(path)))).toEqual([]);
    expect(pathsUnder("workspace")).toEqual(
      expect.arrayContaining(
        AGENTS_DIRS.flatMap((folder) => manifests.map((manifest) => join(folder, manifest))),
      ),
    );
  });
});

// A folder entry's nested `include_only` items are probed as rule files but for those its own `exclude` or the
// manifest's hides (measured on 1.6.7, as the rules block reads them); a file entry and one at which nothing stands
// are probed themselves and no further, so a nested item under either is no reading.
test("a rules manifest entry lists its nested items as the derive probes them: under a folder, the excludes' left out; none under a file entry or a missing one", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const placement: Placement = {
      home: join(dir, "home"),
      userHome: join(dir, "home"),
      workspace: root,
      tree: root,
    };
    layUnder(root, {
      ".git/HEAD": "ref: refs/heads/main\n",
      ".agents/rules.json": JSON.stringify({
        entries: [
          {
            path: "folder",
            include_only: ["nested/gone", "nested/kept.md", "nested/wide"],
            exclude: ["gone"],
          },
          { path: "file.md", include_only: ["nested/under-file"] },
          { path: "missing", include_only: ["nested/under-missing"] },
        ],
        exclude: ["wide"],
      }),
      "folder/.keep": "",
      "file.md": "rule\n",
    });
    const rules = readPaths(placement).unlaid.filter(
      (entry) => entry.kind === "instruction file" || entry.kind === "rule root",
    );

    expect(rules.filter((entry) => entry.path.includes("nested"))).toEqual([
      { path: join(root, "folder", "nested", "kept.md"), kind: "instruction file" },
    ]);
    expect(rules).toContainEqual({ path: join(root, "folder"), kind: "rule root" });
    expect(rules).toContainEqual({ path: join(root, "file.md"), kind: "instruction file" });
    expect(rules).toContainEqual({ path: join(root, "missing"), kind: "rule root" });
  });
});
