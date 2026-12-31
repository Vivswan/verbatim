// The derive starts nothing outside the process: a hook whose output enters the first model call, an MCP server, or
// a plug-in the placement names refuses as ExternalRunError before anything is composed, the file and key named and
// --live pointed at, while the same placement without it derives with its rule file quoted. The locations and the
// shapes are the hooks, MCP, plug-ins and discovery pages' (read 2026-12-31), which no probe measured; a reader that
// read the wrong folder, file, event, manifest, or flag would pass every other test and show only as a live diff.
import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join, sep } from "node:path";
import { attemptAsync } from "es-toolkit";
import { externalRuns } from "../../../../src/harnesses/antigravity/request/config.ts";
import {
  type ExternalRun,
  ExternalRunError,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type { Placement } from "../../../../src/harnesses/contract/records/records.ts";
import type { Request } from "../../../../src/request/records.ts";
import {
  emptyDocument,
  filledFor,
  lay,
  profileFixture,
  requestFor,
  withScratch,
} from "../harness/shared.ts";

const RULES = "# AGENTS.md\n\nAnswer in one short line.\n";
const HANDLER = { type: "command", command: "./scripts/init.sh" };
const GROUP = { matcher: "run_command", hooks: [HANDLER] };
const SERVER = { command: "node", args: ["server.mjs"] };
const MANIFEST = JSON.stringify({ name: "example" });

// A home and a workspace, the workspace holding a rule file, nothing started by either yet.
function placementIn(dir: string): Placement {
  const home = join(dir, "home");
  const workspace = join(dir, "workspace");
  mkdirSync(home, { recursive: true });
  lay(workspace, { "AGENTS.md": RULES });

  return { home, userHome: home, workspace, tree: workspace };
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

    lay(placement.workspace, {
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

    lay(placement.home, {
      ".gemini/config/hooks.json": JSON.stringify({
        PreInvocation: [HANDLER],
        UserPromptSubmit: [HANDLER],
        PostToolUse: [GROUP],
        SessionStart: { PreInvocation: [HANDLER] },
      }),
    });
    lay(placement.workspace, {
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
      lay(placement.workspace, {
        [`${folder}/hooks.json`]: JSON.stringify({
          quiet: { PostToolUse: [GROUP], Stop: [HANDLER] },
        }),
      });
    }
    lay(placement.home, { ".gemini/config/hooks.json": JSON.stringify({ PreToolUse: [GROUP] }) });
    expect(externalRuns(placement)).toEqual([]);

    lay(placement.workspace, { ".agents/hooks.json": "{ not json" });
    expect(() => externalRuns(placement)).toThrow(
      `${join(placement.workspace, ".agents", "hooks.json")} is not JSON`,
    );
    lay(placement.workspace, { ".agents/hooks.json": "[]" });
    expect(() => externalRuns(placement)).toThrow("is not a JSON object");

    // A field of another shape than the hooks page gives refuses by name: an injecting event's handlers at the top
    // level or under a set, and a set's switch.
    const file = join(placement.workspace, ".agents", "hooks.json");
    const malformed: [unknown, string][] = [
      [{ SessionStart: "x" }, "sets SessionStart to no list"],
      [{ my: { SessionStart: {} } }, "sets my.SessionStart to no list"],
      [{ my: { enabled: "no", SessionStart: [HANDLER] } }, "sets my.enabled to no boolean"],
    ];
    for (const [body, said] of malformed) {
      lay(placement.workspace, { ".agents/hooks.json": JSON.stringify(body) });
      expect(() => externalRuns(placement), said).toThrow(`${file} ${said}`);
    }
  });
});

test("an mcp_config.json names each server under mcpServers but a disabled one, in the home and in each workspace folder", async () => {
  await withScratch((dir) => {
    const placement = placementIn(dir);
    lay(placement.workspace, {
      ".agents/mcp_config.json": JSON.stringify({
        mcpServers: {
          local: SERVER,
          remote: { serverUrl: "https://example.com/mcp/", disabled: true },
        },
      }),
      "_agent/mcp_config.json": JSON.stringify({ mcpServers: { legacy: SERVER } }),
    });
    lay(placement.home, {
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

    lay(placement.workspace, {
      ".agents/mcp_config.json": JSON.stringify({
        mcpServers: { local: { ...SERVER, disabled: true } },
      }),
      "_agent/mcp_config.json": JSON.stringify({ mcpServers: {} }),
    });
    lay(placement.home, { ".gemini/config/mcp_config.json": JSON.stringify({ other: 1 }) });
    expect(externalRuns(placement)).toEqual([]);

    // A field of another shape than the MCP page gives refuses by name: the map, and an entry's switch.
    const file = join(placement.workspace, ".agents", "mcp_config.json");
    const malformed: [unknown, string][] = [
      [{ mcpServers: ["a"] }, "sets mcpServers to no object"],
      [{ mcpServers: null }, "sets mcpServers to no object"],
      [{ mcpServers: { a: { disabled: "true" } } }, "sets mcpServers.a.disabled to no boolean"],
    ];
    for (const [body, said] of malformed) {
      lay(placement.workspace, { ".agents/mcp_config.json": JSON.stringify(body) });
      expect(() => externalRuns(placement), said).toThrow(`${file} ${said}`);
    }
  });
});

test("a plug-in is named by its manifest, the nested one over the root one, under each folder's plugins directory, through a linked folder, and through a plugins.json entry's folder, single plug-in, names, and home path", async () => {
  await withScratch((dir) => {
    const placement = placementIn(dir);
    const plugins = join(placement.workspace, ".agents", "plugins");
    lay(placement.workspace, {
      ".agents/plugins/alpha/plugin.json": MANIFEST,
      ".agents/plugins/alpha/.antigravity-plugin/plugin.json": MANIFEST,
      ".agents/plugins/beta/.gemini-plugin/plugin.json": MANIFEST,
      ".agents/plugins/gamma/README.md": "# no manifest\n",
      "_agents/plugins/delta/plugin.json": MANIFEST,
    });
    lay(dir, { "outside/linked/plugin.json": MANIFEST });
    symlinkSync(join(dir, "outside", "linked"), join(plugins, "linked"));

    expect(filesOf(externalRuns(placement))).toEqual([
      join(plugins, "alpha", ".antigravity-plugin", "plugin.json"),
      join(plugins, "beta", ".gemini-plugin", "plugin.json"),
      join(plugins, "linked", "plugin.json"),
      join(placement.workspace, "_agents", "plugins", "delta", "plugin.json"),
    ]);
    const [first] = externalRuns(placement);
    expect(first).toMatchObject({ kind: "plug-in", row: "external-runs" });
    expect(first?.key).toBeUndefined();

    // A manifest's entries: a folder read under its include names alone, a nested name compared whole, a name in
    // both lists kept; a folder scanned one level deep under its exclude names; a single plug-in folder; a
    // home-relative path; a relative path falling back to the repository root; a missing path; the manifest's own
    // exclude hides a name in every location.
    lay(placement.workspace, {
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
            include_only: ["kept", "both", "team/nested"],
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
    lay(placement.home, { "shared/plugin.json": MANIFEST });
    expect(filesOf(externalRuns(placement))).toEqual([
      join(plugins, "alpha", ".antigravity-plugin", "plugin.json"),
      join(plugins, "linked", "plugin.json"),
      join(placement.workspace, "tools", "plugins", "kept", "plugin.json"),
      join(placement.workspace, "tools", "plugins", "both", "plugin.json"),
      join(placement.workspace, "tools", "plugins", "team", "nested", "plugin.json"),
      join(placement.workspace, "more", "other", "plugin.json"),
      join(placement.workspace, "single", "plugin.json"),
      join(placement.home, "shared", "plugin.json"),
      join(placement.workspace, "_agents", "plugins", "delta", "plugin.json"),
    ]);

    // A manifest inheriting another refuses by the manifest and the key, after the plug-ins found.
    lay(placement.workspace, {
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
      lay(placement.workspace, { "_agent/plugins.json": JSON.stringify(body) });
      expect(() => externalRuns(placement), said).toThrow(`${manifest} ${said}`);
    }
    lay(placement.workspace, {
      "solo/plugin.json": MANIFEST,
      "_agent/plugins.json": JSON.stringify({ entries: [{ path: "solo", exclude: [""] }] }),
    });
    expect(filesOf(externalRuns(placement))).toContain(
      join(placement.workspace, "solo", "plugin.json"),
    );
  });
});

// The repository root is the nearest ancestor holding a marker (`REPOSITORY_MARKERS`), a .jj directory here.
test("every directory up to the repository root is read; a relative manifest path stands beside the folder, else at that root; an absolute one, a dot segment resolved, is read where the tree stands; a file named like a folder passed over", async () => {
  await withScratch((dir) => {
    const root = join(dir, "repo");
    const tree = join(root, "services", "api");
    const workspace = join(dir, "claimed", "api");
    lay(root, {
      ".jj/repo": "",
      ".agents/hooks.json": JSON.stringify({ root: { PreInvocation: [HANDLER] } }),
      ".agents/plugins/rooted/plugin.json": MANIFEST,
      "tools/one/plugin.json": MANIFEST,
      "shared/other/plugin.json": MANIFEST,
      // The fourth entry spells the claimed workspace with a dot segment, which the workspace resolves away.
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
      tree,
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

    // A manifest that is not JSON under the laid tree refuses by its claimed path.
    lay(root, { "services/api/.agents/plugins/bad/plugin.json": "{ not json" });
    expect(() => externalRuns(placement)).toThrow(
      `${join(workspace, ".agents", "plugins", "bad", "plugin.json")} is not JSON`,
    );
  });
});

// A home-relative entry is laid like an absolute one: where the user home holds the claimed workspace, the entry
// under it is read where the tree stands, and named under the claim.
test("a home-relative manifest entry under the claimed workspace is read where the tree stands", async () => {
  await withScratch((dir) => {
    const home = join(dir, "home");
    const workspace = join(home, "project");
    const tree = join(dir, "tree");
    mkdirSync(home, { recursive: true });
    lay(tree, {
      "AGENTS.md": RULES,
      ".agents/plugins.json": JSON.stringify({ entries: [{ path: "~/project/tools" }] }),
      "tools/plugin.json": MANIFEST,
    });
    const placement: Placement = { home, userHome: home, workspace, tree };

    expect(filesOf(externalRuns(placement))).toEqual([join(workspace, "tools", "plugin.json")]);
  });
});

test("the derive refuses the first run as ExternalRunError, the file and key named and --live pointed at, and the same placement without it derives with the rule file quoted", async () => {
  await withScratch(async (dir) => {
    const placement = placementIn(dir);
    const control = await derive(placement);
    expect(control.system?.[0]?.text).toContain("<user_rules>");
    expect(control.system?.[0]?.text).toContain(RULES.trim());

    const hooks = join(placement.workspace, ".agents", "hooks.json");
    lay(placement.workspace, {
      ".agents/hooks.json": JSON.stringify({ "my-hooks": { SessionStart: [HANDLER] } }),
    });
    const [refused] = await attemptAsync(() => derive(placement));
    expect(refused).toBeInstanceOf(ExternalRunError);
    expect((refused as Error).message).toBe(
      `${hooks} sets ["my-hooks"].SessionStart, whose handlers the hooks page says inject steps once the session starts, before the first model call; ` +
        "the derive starts no hook outside the process (GAPS external-runs); run with --live, which leaves it to the harness",
    );

    // A set of events after the first call, and a disabled set of an injecting one, leave the derive to proceed.
    lay(placement.workspace, {
      ".agents/hooks.json": JSON.stringify({
        "my-hooks": { Stop: [HANDLER] },
        off: { enabled: false, SessionStart: [HANDLER] },
      }),
    });
    expect((await derive(placement)).system?.[0]?.text).toContain("<user_rules>");

    const plugin = join(placement.workspace, ".agents", "plugins", "alpha", "plugin.json");
    lay(placement.workspace, { ".agents/plugins/alpha/plugin.json": MANIFEST });
    const [plugged] = await attemptAsync(() => derive(placement));
    expect(plugged).toBeInstanceOf(ExternalRunError);
    expect((plugged as ExternalRunError).run).toMatchObject({ kind: "plug-in", file: plugin });
    expect((plugged as Error).message).toMatch(
      /^.* a plug-in manifest, .*; the derive starts no plug-in outside the process \(GAPS external-runs\); run with --live, which leaves it to the harness$/,
    );
  });
});
